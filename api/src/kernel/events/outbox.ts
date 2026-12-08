// api/src/kernel/events/outbox.ts
// Postgres 事务性 Outbox：publish(tx, event) + subscribe(pool, consumer, type, handler)
// - publish 与业务写入共享同一事务，COMMIT 后才可见并触发 pg_notify('kernel_outbox', type)
// - subscribe 采用轮询 + LISTEN 唤醒，FOR UPDATE SKIP LOCKED 保证并发消费者不重复执行
// - handler 在 SAVEPOINT 内执行：失败回滚业务写入、递增 attempts、指数退避，超过 max_attempts 进 dead_letter
// - 消费进程中途崩溃时 Postgres 自动回滚并释放行锁，重启后自动续消费

import type {
  OutboxClaimOptions,
  OutboxEvent,
  OutboxHandler,
  OutboxPool,
  OutboxPoolClient,
  OutboxQueryClient,
  OutboxSubscribeOptions,
  OutboxSubscription,
  PublishEventInput,
  PublishedOutboxEvent,
} from './types.js';

export const OUTBOX_NOTIFY_CHANNEL = 'kernel_outbox';
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_BASE_BACKOFF_MS = 1_000;
const DEFAULT_MAX_BACKOFF_MS = 60_000;
const DEFAULT_POLL_INTERVAL_MS = 1_500;

export function computeBackoffMs(
  attempt: number,
  baseBackoffMs = DEFAULT_BASE_BACKOFF_MS,
  maxBackoffMs = DEFAULT_MAX_BACKOFF_MS,
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const raw = baseBackoffMs * Math.pow(2, safeAttempt - 1);
  return Math.min(raw, maxBackoffMs);
}

/**
 * 在调用方的数据库事务 tx 中写入一条 outbox 事件。
 * 事务回滚时事件与 pg_notify 都会一并撤销。
 */
export async function publish<TPayload extends Record<string, unknown>>(
  tx: OutboxQueryClient,
  input: PublishEventInput<TPayload>,
): Promise<PublishedOutboxEvent> {
  const workspaceId = String(input.workspaceId ?? '').trim();
  if (!workspaceId) {
    throw new Error('outbox.publish: workspaceId is required');
  }
  const type = String(input.type ?? '').trim();
  if (!type) {
    throw new Error('outbox.publish: type is required');
  }
  const maxAttempts = input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const availableAt = input.availableAt ?? new Date();

  const res = await tx.query<{ id: string; created_at: string }>(
    `INSERT INTO kernel_outbox (workspace_id, type, payload, max_attempts, available_at)
     VALUES ($1, $2, $3::jsonb, $4, $5)
     RETURNING id::text AS id, created_at::text AS created_at`,
    [workspaceId, type, JSON.stringify(input.payload ?? {}), maxAttempts, availableAt],
  );
  const row = res.rows[0];
  if (!row) {
    throw new Error('outbox.publish: insert returned no row');
  }

  // PostgreSQL 仅在事务 COMMIT 后派发 NOTIFY；ROLLBACK 时自动丢弃
  await tx.query(`SELECT pg_notify($1, $2)`, [OUTBOX_NOTIFY_CHANNEL, type]);

  return {
    id: row.id,
    workspaceId,
    type,
    createdAt: row.created_at,
  };
}

interface OutboxRow {
  id: string;
  workspace_id: string;
  type: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
  created_at: string;
}

/**
 * 抢占并处理单条就绪事件。返回 true 表示处理了一条（成功或记录失败），false 表示队列当前为空。
 */
export async function claimAndProcessOnce<TPayload extends Record<string, unknown>>(
  pool: OutboxPool,
  consumer: string,
  type: string,
  handler: OutboxHandler<TPayload>,
  options?: OutboxClaimOptions,
): Promise<boolean> {
  const consumerName = String(consumer ?? '').trim();
  if (!consumerName) throw new Error('outbox.claimAndProcessOnce: consumer is required');
  const eventType = String(type ?? '').trim();
  if (!eventType) throw new Error('outbox.claimAndProcessOnce: type is required');

  const client = await pool.connect();
  let inTx = false;
  try {
    await client.query('BEGIN');
    inTx = true;

    const claimParams = [eventType, consumerName];
    const workspaceFilter = options?.workspaceId ? `AND o.workspace_id = $${claimParams.push(options.workspaceId)}::uuid` : '';
    const eventFilter = options?.eventId ? `AND o.id = $${claimParams.push(options.eventId)}::uuid` : '';
    const claimed = await client.query<OutboxRow>(
      `SELECT o.id::text AS id,
              o.workspace_id::text AS workspace_id,
              o.type,
              o.payload,
              o.attempts,
              o.max_attempts,
              o.created_at::text AS created_at
         FROM kernel_outbox o
        WHERE o.type = $1
          ${workspaceFilter} ${eventFilter}
          AND o.status = 'pending'
          AND o.available_at <= NOW()
          AND NOT EXISTS (
            SELECT 1 FROM kernel_outbox_consumed c
             WHERE c.event_id = o.id AND c.consumer = $2
          )
        ORDER BY o.available_at ASC, o.created_at ASC
        LIMIT 1
        FOR UPDATE OF o SKIP LOCKED`,
      claimParams,
    );

    const row = claimed.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      inTx = false;
      return false;
    }

    const event: OutboxEvent<TPayload> = {
      id: row.id,
      workspaceId: row.workspace_id,
      type: row.type,
      payload: (row.payload ?? {}) as TPayload,
      attempts: Number(row.attempts ?? 0),
      maxAttempts: Number(row.max_attempts ?? DEFAULT_MAX_ATTEMPTS),
      createdAt: row.created_at,
    };

    await client.query('SAVEPOINT outbox_before_handler');
    try {
      // The SELECT snapshot can predate a competing consumer's COMMIT. Reserve the receipt
      // before invoking the handler; errors roll both the receipt and its effects back.
      const receipt = await client.query(
        `INSERT INTO kernel_outbox_consumed (event_id, consumer, workspace_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (event_id, consumer) DO NOTHING RETURNING event_id`,
        [event.id, consumerName, event.workspaceId],
      );
      if (receipt.rows.length) {
        await handler(event, {tx:client,workspaceId:event.workspaceId,consumer:consumerName});
      }
      await client.query('RELEASE SAVEPOINT outbox_before_handler');
      await client.query('COMMIT');
      inTx = false;
      return true;
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT outbox_before_handler');
      const nextAttempts = event.attempts + 1;
      const isDead = nextAttempts >= event.maxAttempts;
      const nextStatus = isDead ? 'dead_letter' : 'pending';
      const backoffMs = computeBackoffMs(
        nextAttempts,
        options?.baseBackoffMs,
        options?.maxBackoffMs,
      );
      const nextAvailable = new Date(Date.now() + backoffMs);
      const errMsg = err instanceof Error ? err.message : String(err);

      await client.query(
        `UPDATE kernel_outbox
            SET attempts = $2,
                status = $3,
                last_error = $4,
                available_at = $5
          WHERE id = $1`,
        [event.id, nextAttempts, nextStatus, errMsg.slice(0, 2000), nextAvailable],
      );
      await client.query('COMMIT');
      inTx = false;
      return true;
    }
  } catch (outerErr) {
    if (inTx) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* ignore rollback failure */
      }
    }
    throw outerErr;
  } finally {
    client.release();
  }
}

/**
 * 订阅指定事件类型：后台定时轮询 + 可选 LISTEN 实时唤醒。
 */
export function subscribe<TPayload extends Record<string, unknown>>(
  pool: OutboxPool,
  consumer: string,
  type: string,
  handler: OutboxHandler<TPayload>,
  options?: OutboxSubscribeOptions,
): OutboxSubscription {
  const pollIntervalMs = options?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const enableListen = options?.enableListen ?? true;
  let stopped = false;
  let draining = false;
  let pendingDrain = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let listenClient: OutboxPoolClient | null = null;
  let activeDrain: Promise<void> | null = null;

  const drain = (): void => {
    if (stopped) return;
    if (draining) {
      pendingDrain = true;
      return;
    }
    draining = true;
    activeDrain = (async () => {
      try {
        while (!stopped) {
          const processed = await claimAndProcessOnce(pool, consumer, type, handler, options);
          if (!processed) break;
        }
      } catch (err) {
        options?.onError?.(err);
      } finally {
        draining = false;
        activeDrain = null;
        if (pendingDrain && !stopped) {
          pendingDrain = false;
          drain();
        }
      }
    })();
  };

  // 启动时立即消费一次 + 定时轮询兜底
  drain();
  timer = setInterval(drain, pollIntervalMs);
  if (typeof (timer as any).unref === 'function') {
    (timer as any).unref();
  }

  const onNotification = (msg: { channel: string; payload?: string }) => {
    if (msg.channel === OUTBOX_NOTIFY_CHANNEL && (!msg.payload || msg.payload === type)) {
      drain();
    }
  };
  const onListenError = (err: Error) => {
    options?.onError?.(err);
  };

  if (enableListen) {
    void (async () => {
      try {
        const c = await pool.connect();
        if (stopped) {
          c.release();
          return;
        }
        listenClient = c;
        c.on?.('notification', onNotification);
        c.on?.('error', onListenError);
        await c.query(`LISTEN ${OUTBOX_NOTIFY_CHANNEL}`);
      } catch (err) {
        options?.onError?.(err);
      }
    })();
  }

  return {
    async stop() {
      stopped = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (listenClient) {
        const c = listenClient;
        listenClient = null;
        try {
          c.removeListener?.('notification', onNotification);
          c.removeListener?.('error', onListenError);
          await c.query(`UNLISTEN ${OUTBOX_NOTIFY_CHANNEL}`);
        } catch {
          /* ignore */
        } finally {
          c.release();
        }
      }
      if (activeDrain) {
        await activeDrain;
      }
    },
  };
}
