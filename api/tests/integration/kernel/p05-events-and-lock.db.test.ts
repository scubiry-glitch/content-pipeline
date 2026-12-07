// P0.5 集成测试：跨进程 OutboxEventBus 投递 + WorkspaceLock pg_advisory_xact_lock 跨进程互斥
import 'dotenv/config';
import { describe, it, expect, afterAll } from 'vitest';
import pg from 'pg';
import { createOutboxEventBus } from '../../../src/kernel/events/index.js';
import { WorkspaceLock } from '../../../src/modules/meeting-notes/runs/workspaceLock.js';
import {
  RELATION_CHANGED_EVENT,
  MEETING_ANALYZED_EVENT,
} from '../../../src/modules/meeting-notes/l3/propagation.js';

function makeIndependentPool(): pg.Pool {
  if (process.env.DATABASE_URL?.trim()) {
    return new pg.Pool({ connectionString: process.env.DATABASE_URL.trim(), max: 4 });
  }
  return new pg.Pool({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME || 'author',
    user: process.env.DB_USER || 'scubiry',
    password: process.env.DB_PASSWORD || '',
    max: 4,
  });
}

let poolA: pg.Pool | null = null;
let poolB: pg.Pool | null = null;
let workspaceId = '';

try {
  poolA = makeIndependentPool();
  poolB = makeIndependentPool();
  const r = await poolA.query(`SELECT id::text FROM workspaces LIMIT 1`);
  workspaceId = r.rows[0]?.id ?? '';
} catch {
  poolA = null;
  poolB = null;
}

describe.skipIf(!poolA || !poolB || !workspaceId)('P0.5 跨进程事件投递与 advisory lock（真库集成测试）', () => {
  afterAll(async () => {
    try {
      await poolA?.query(`DELETE FROM kernel_outbox WHERE payload->>'_p05Test' = 'true'`);
    } catch {
      /* ignore */
    }
    await poolA?.end();
    await poolB?.end();
  });

  it('模拟 API 与 Worker 两进程：A 发出 relation.changed 与 meeting.analyzed，B 消费到且只消费一次', async () => {
    const tag = `p05-${Date.now()}`;
    const busApi = createOutboxEventBus({
      pool: poolA!,
      consumerPrefix: `api-${tag}`,
      pollIntervalMs: 40,
      enableListen: false,
    });
    const busWorker1 = createOutboxEventBus({
      pool: poolB!,
      consumerPrefix: `worker-${tag}`,
      pollIntervalMs: 40,
      enableListen: true,
    });
    const busWorker2 = createOutboxEventBus({
      pool: poolA!,
      consumerPrefix: `worker-${tag}`, // 同消费者名、双实例并发
      pollIntervalMs: 40,
      enableListen: true,
    });

    const relReceived: Array<{ worker: string; tag: string }> = [];
    const analyzedReceived: Array<{ worker: string; meetingId: string }> = [];

    busWorker1.subscribe(RELATION_CHANGED_EVENT, async (p) => {
      if (p?.tag !== tag) return;
      await new Promise((r) => setTimeout(r, 40));
      relReceived.push({ worker: 'w1', tag: p.tag });
    });
    busWorker2.subscribe(RELATION_CHANGED_EVENT, async (p) => {
      if (p?.tag !== tag) return;
      await new Promise((r) => setTimeout(r, 40));
      relReceived.push({ worker: 'w2', tag: p.tag });
    });
    busWorker1.subscribe(MEETING_ANALYZED_EVENT, async (p) => {
      if (p?.tag !== tag) return;
      analyzedReceived.push({ worker: 'w1', meetingId: p.meetingId });
    });
    busWorker2.subscribe(MEETING_ANALYZED_EVENT, async (p) => {
      if (p?.tag !== tag) return;
      analyzedReceived.push({ worker: 'w2', meetingId: p.meetingId });
    });

    try {
      await busApi.publish(RELATION_CHANGED_EVENT, {
        workspaceId,
        meetingIds: ['m-1'],
        cause: 'p05-test',
        tag,
        _p05Test: 'true',
      });
      await busApi.publish(MEETING_ANALYZED_EVENT, {
        workspaceId,
        meetingId: 'm-1',
        tag,
        _p05Test: 'true',
      });

      const deadline = Date.now() + 2500;
      while ((relReceived.length < 1 || analyzedReceived.length < 1) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 30));
      }
      // 额外等待一轮轮询，确认不会被第二个 worker 重复消费
      await new Promise((r) => setTimeout(r, 120));

      expect(relReceived).toHaveLength(1);
      expect(analyzedReceived).toHaveLength(1);
      expect(analyzedReceived[0].meetingId).toBe('m-1');
    } finally {
      await Promise.all([busApi.stop(), busWorker1.stop(), busWorker2.stop()]);
    }
  });

  it('两个独立连接池上的 WorkspaceLock 通过 pg_advisory_xact_lock 跨进程互斥', async () => {
    const lockProcA = new WorkspaceLock({ pool: poolA!, lockPrefix: 'mn:test:' });
    const lockProcB = new WorkspaceLock({ pool: poolB!, lockPrefix: 'mn:test:' });

    const key = `ws-cross-proc-${Date.now()}`;
    const otherKey = `ws-other-${Date.now()}`;
    const events: string[] = [];

    let releaseA!: () => void;
    const aEntered = new Promise<void>((resolve) => {
      void lockProcA.run(key, 1, async () => {
        events.push('A-enter');
        resolve();
        await new Promise<void>((r) => {
          releaseA = r;
        });
        events.push('A-exit');
      });
    });

    await aEntered;

    // 进程 B 尝试获取同一 key：必须阻塞直到 A 退出
    const bPromise = lockProcB.run(key, 2, async () => {
      events.push('B-enter');
      events.push('B-exit');
    });

    // 进程 B 获取不同 key：不应被阻塞
    await lockProcB.run(otherKey, 1, async () => {
      events.push('other-ok');
    });

    await new Promise((r) => setTimeout(r, 60));
    expect(events).toEqual(['A-enter', 'other-ok']);

    releaseA();
    await bPromise;

    expect(events).toEqual(['A-enter', 'other-ok', 'A-exit', 'B-enter', 'B-exit']);
  });
});
