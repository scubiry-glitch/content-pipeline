// api/src/kernel/events/outboxEventBus.ts
// 同进程兼容 shim + Postgres 事务性 Outbox EventBus 实现（ADR-006 P0.5）
//
// - 对于 OUTBOX_EVENTS（如 mn.relation.changed、meeting.analyzed），当提供 pool 且载荷含 workspaceId 时，
//   publish 写入 kernel_outbox，subscribe 通过轮询 + LISTEN 消费（跨进程可靠、幂等）；
// - 未提供 pool 或非 outbox 事件时，自动回退同进程 EventEmitter shim，保证现有单测零改动兼容。

import { exchangeTarget } from '../../config/meetingExchange.js';
import { isHttpReplica } from '../../config/databaseBoot.js';
import { EventEmitter } from 'node:events';
import { publish as outboxPublish, subscribe as outboxSubscribe } from './outbox.js';
import type { OutboxPool, OutboxSubscription } from './types.js';

export const DEFAULT_OUTBOX_EVENTS = new Set<string>([
  'mn.relation.changed',
  'relation.changed',
  'meeting.analyzed',
  'mn.meeting.analyzed',
]);

export interface OutboxEventBusOptions {
  /** Postgres 连接池（或懒加载 getter）；为 null/undefined 时退回进程内 EventEmitter */
  pool?: OutboxPool | (() => OutboxPool | null) | null;
  /** 消费者前缀，区分不同模块/进程消费同一事件 */
  consumerPrefix: string;
  /** 走持久化 outbox 的事件名集合 */
  outboxEvents?: Iterable<string>;
  pollIntervalMs?: number;
  enableListen?: boolean;
  onError?: (err: unknown) => void;
}

export class OutboxEventBus {
  private readonly emitter = new EventEmitter();
  private readonly consumerPrefix: string;
  private readonly outboxEvents: Set<string>;
  private readonly poolProvider: () => OutboxPool | null;
  private readonly pollIntervalMs?: number;
  private readonly enableListen?: boolean;
  private readonly onError?: (err: unknown) => void;
  private readonly subscriptions = new Map<string, OutboxSubscription[]>();

  constructor(options: OutboxEventBusOptions) {
    this.emitter.setMaxListeners(50);
    this.consumerPrefix = options.consumerPrefix;
    this.outboxEvents = new Set(options.outboxEvents ?? DEFAULT_OUTBOX_EVENTS);
    this.pollIntervalMs = options.pollIntervalMs;
    this.enableListen = options.enableListen;
    this.onError = options.onError;
    const pool = options.pool;
    this.poolProvider = typeof pool === 'function' ? pool : () => pool ?? null;
  }

  private resolvePool(): OutboxPool | null {
    try {
      return this.poolProvider();
    } catch {
      return null;
    }
  }

  async publish(event: string, payload: any): Promise<void> {
    const pool = this.outboxEvents.has(event) ? this.resolvePool() : null;
    const workspaceId =
      payload && typeof payload === 'object' && typeof payload.workspaceId === 'string'
        ? payload.workspaceId.trim()
        : '';

    if (pool && workspaceId) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await outboxPublish(client, {
          workspaceId,
          type: event,
          payload: payload as Record<string, unknown>,
        });
        await client.query('COMMIT');
        return;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          /* ignore */
        }
        throw err;
      } finally {
        client.release();
      }
    }

    // 同进程 shim 回退（无 pool、非 outbox 事件或载荷缺 workspaceId）
    this.emitter.emit(event, payload);
  }

  subscribe(event: string, handler: (payload: any) => Promise<void>): void {
    const pool = this.outboxEvents.has(event) ? this.resolvePool() : null;
    // HTTP snapshots publish to the outbox. Only the regular services poll and LISTEN.
    if (pool && !isHttpReplica() && !exchangeTarget()) {
      const consumer = `${this.consumerPrefix}:${event}`;
      const sub = outboxSubscribe(
        pool,
        consumer,
        event,
        async (evt) => {
          await handler({ ...evt.payload, workspaceId: evt.workspaceId });
        },
        {
          pollIntervalMs: this.pollIntervalMs,
          enableListen: this.enableListen,
          onError: this.onError,
        },
      );
      const list = this.subscriptions.get(event) ?? [];
      list.push(sub);
      this.subscriptions.set(event, list);
    }

    // 同时注册进程内监听，保证无 workspaceId 的回退事件仍可触发
    this.emitter.on(event, (payload) => {
      handler(payload).catch((err) => {
        if (this.onError) this.onError(err);
        else console.error(`[OutboxEventBus:${this.consumerPrefix}] Error handling ${event}:`, err);
      });
    });
  }

  unsubscribe(event: string): void {
    this.emitter.removeAllListeners(event);
    const list = this.subscriptions.get(event);
    if (list) {
      this.subscriptions.delete(event);
      for (const s of list) {
        void s.stop();
      }
    }
  }

  async stop(): Promise<void> {
    this.emitter.removeAllListeners();
    const all: Promise<void>[] = [];
    for (const list of this.subscriptions.values()) {
      for (const s of list) all.push(s.stop());
    }
    this.subscriptions.clear();
    await Promise.all(all);
  }
}

export function createOutboxEventBus(options: OutboxEventBusOptions): OutboxEventBus {
  return new OutboxEventBus(options);
}
