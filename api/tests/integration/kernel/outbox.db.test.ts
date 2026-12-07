// P0.4 集成测试：事务性 Outbox（真库验证）
// 验收覆盖：
//   1. 事务回滚时事件不发出；
//   2. 两个消费进程并发时，同一事件只生效一次；
//   3. 进程被杀后重启能继续消费；
//   4. 失败指数退避重试，超过 max_attempts 进入 dead_letter。
import 'dotenv/config';
import { describe, it, expect, afterAll } from 'vitest';
import { createPool } from '../../../src/db/connection.js';
import {
  publish,
  claimAndProcessOnce,
  subscribe,
} from '../../../src/kernel/events/index.js';

let pool: any = null;
let workspaceId = '';
const createdEventIds: string[] = [];

try {
  pool = createPool();
  const r = await pool.query(`SELECT id::text FROM workspaces LIMIT 1`);
  workspaceId = r.rows[0]?.id ?? '';
} catch {
  pool = null;
}

describe.skipIf(!pool || !workspaceId)('P0.4 kernel/events 事务性 Outbox（真库集成测试）', () => {
  afterAll(async () => {
    if (pool && createdEventIds.length > 0) {
      try {
        await pool.query(`DELETE FROM kernel_outbox WHERE id = ANY($1::uuid[])`, [createdEventIds]);
      } catch {
        /* ignore */
      }
    }
  });

  it('事务回滚时事件不落库、不被消费', async () => {
    const type = `test.rollback.${Date.now()}`;
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const evt = await publish(c, {
        workspaceId,
        type,
        payload: { marker: 'rolled-back' },
      });
      await c.query('ROLLBACK');

      const check = await pool.query(`SELECT id FROM kernel_outbox WHERE id = $1`, [evt.id]);
      expect(check.rows).toHaveLength(0);

      let handled = 0;
      const did = await claimAndProcessOnce(pool, 'test-consumer', type, async () => {
        handled += 1;
      });
      expect(did).toBe(false);
      expect(handled).toBe(0);
    } finally {
      c.release();
    }
  });

  it('两个消费进程并发抢同一事件时，只生效一次', async () => {
    const type = `test.concurrent.${Date.now()}`;
    const c = await pool.connect();
    let eventId = '';
    try {
      await c.query('BEGIN');
      const evt = await publish(c, {
        workspaceId,
        type,
        payload: { seq: 1 },
      });
      eventId = evt.id;
      createdEventIds.push(eventId);
      await c.query('COMMIT');
    } finally {
      c.release();
    }

    const handledBy: string[] = [];
    const slowHandler = (worker: string) => async () => {
      await new Promise((r) => setTimeout(r, 80));
      handledBy.push(worker);
    };

    const [r1, r2] = await Promise.all([
      claimAndProcessOnce(pool, 'shared-consumer', type, slowHandler('w1')),
      claimAndProcessOnce(pool, 'shared-consumer', type, slowHandler('w2')),
    ]);

    expect([r1, r2].filter(Boolean)).toHaveLength(1);
    expect(handledBy).toHaveLength(1);

    // 再次消费应幂等返回 false
    const r3 = await claimAndProcessOnce(pool, 'shared-consumer', type, slowHandler('w3'));
    expect(r3).toBe(false);
    expect(handledBy).toHaveLength(1);
  });

  it('消费进程中途崩溃（连接回滚）后，重启的新消费者可继续消费', async () => {
    const type = `test.crash.${Date.now()}`;
    const c = await pool.connect();
    let eventId = '';
    try {
      await c.query('BEGIN');
      const evt = await publish(c, { workspaceId, type, payload: { crash: true } });
      eventId = evt.id;
      createdEventIds.push(eventId);
      await c.query('COMMIT');
    } finally {
      c.release();
    }

    // 模拟进程 A 抢到锁后被杀（未提交直接 ROLLBACK 释放连接）
    const crashedClient = await pool.connect();
    try {
      await crashedClient.query('BEGIN');
      const locked = await crashedClient.query(
        `SELECT id FROM kernel_outbox WHERE id = $1 FOR UPDATE SKIP LOCKED`,
        [eventId],
      );
      expect(locked.rows).toHaveLength(1);
      // 锁持有期间，其他消费者跳过该行
      const skipped = await claimAndProcessOnce(pool, 'crash-consumer', type, async () => {});
      expect(skipped).toBe(false);
      await crashedClient.query('ROLLBACK');
    } finally {
      crashedClient.release();
    }

    // 进程 B 重启后通过 subscribe 消费该事件
    const received: string[] = [];
    const sub = subscribe(
      pool,
      'crash-consumer',
      type,
      async (evt) => {
        received.push(evt.id);
      },
      { pollIntervalMs: 40, enableListen: true },
    );

    try {
      const deadline = Date.now() + 2000;
      while (received.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 30));
      }
      expect(received).toEqual([eventId]);
    } finally {
      await sub.stop();
    }
  });

  it('失败按指数退避重试，超过 max_attempts 转入 dead_letter', async () => {
    const type = `test.retry.${Date.now()}`;
    const c = await pool.connect();
    let eventId = '';
    try {
      await c.query('BEGIN');
      const evt = await publish(c, {
        workspaceId,
        type,
        payload: { fail: true },
        maxAttempts: 2,
      });
      eventId = evt.id;
      createdEventIds.push(eventId);
      await c.query('COMMIT');
    } finally {
      c.release();
    }

    // 第 1 次失败：attempts=1, status 仍为 pending, available_at 被推后
    await claimAndProcessOnce(
      pool,
      'retry-consumer',
      type,
      async () => {
        throw new Error('err-1');
      },
      { baseBackoffMs: 10 },
    );
    const after1 = (await pool.query(`SELECT status, attempts, last_error FROM kernel_outbox WHERE id = $1`, [eventId])).rows[0];
    expect(after1.status).toBe('pending');
    expect(after1.attempts).toBe(1);
    expect(after1.last_error).toContain('err-1');

    // 等待短退避后第 2 次失败：attempts=2 >= max_attempts → dead_letter
    await new Promise((r) => setTimeout(r, 25));
    await claimAndProcessOnce(
      pool,
      'retry-consumer',
      type,
      async () => {
        throw new Error('err-2');
      },
      { baseBackoffMs: 10 },
    );
    const after2 = (await pool.query(`SELECT status, attempts, last_error FROM kernel_outbox WHERE id = $1`, [eventId])).rows[0];
    expect(after2.status).toBe('dead_letter');
    expect(after2.attempts).toBe(2);
    expect(after2.last_error).toContain('err-2');
  });
});
