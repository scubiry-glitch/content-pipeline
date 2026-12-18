// ADR-006 P6.8：会议模块发 mn.relation.changed，CEO 必须能收到并标记 ceo_l4_dirty。
//
// 线上会议模块与 CEO 用的是两条独立总线（server.ts 的 sharedEventBus / CEO 自己的 OutboxEventBus）。
// 原来的 ceo-l4.test.ts 用同一条总线收发，测不出这个接线问题。这里用一个内存版 kernel_outbox
// 把两条总线连起来：会议模块那条必须把事件写进 outbox，CEO 那条按 consumer「ceo」消费。
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createOutboxEventBus, type OutboxPool } from '../../../src/kernel/events/index.js';
import { createMeetingNotesEventBus } from '../../../src/modules/meeting-notes/adapters/pipeline.js';
import { LocalEventBus } from '../../../src/modules/meeting-notes/index.js';
import { emitRelationChanged } from '../../../src/modules/meeting-notes/l3/propagation.js';
import { registerCeoRelationDirtySubscriber } from '../../../src/modules/ceo/l4/subscriber.js';

const WS = '35c6d155-da46-4630-a813-2b2f04f4f8a6';
const SCOPE = '11111111-1111-4111-8111-111111111111';
const MEETING = '22222222-2222-4222-8222-222222222222';

/** 内存版 kernel_outbox：只实现 publish / claim / consumed 用到的语句 */
function memoryOutbox() {
  const events: Array<{ id: string; workspace_id: string; type: string; payload: any; status: string; attempts: number; max_attempts: number }> = [];
  const consumed = new Set<string>();
  let seq = 0;
  const client = {
    query: vi.fn(async (sql: string, params: any[] = []) => {
      if (sql.includes('INSERT INTO kernel_outbox_consumed')) {
        const key = `${params[0]}|${params[1]}`;
        if (consumed.has(key)) return { rows: [] };
        consumed.add(key);
        return { rows: [{ event_id: params[0] }] };
      }
      if (sql.includes('INSERT INTO kernel_outbox')) {
        const id = `evt-${++seq}`;
        events.push({
          id, workspace_id: params[0], type: params[1],
          payload: typeof params[2] === 'string' ? JSON.parse(params[2]) : params[2],
          status: 'pending', attempts: 0, max_attempts: Number(params[3] ?? 5),
        });
        return { rows: [{ id, created_at: new Date().toISOString() }] };
      }
      if (sql.includes('SKIP LOCKED')) {
        const row = events.find((e) => e.type === params[0] && e.status === 'pending' && !consumed.has(`${e.id}|${params[1]}`));
        return { rows: row ? [{ ...row, created_at: new Date().toISOString() }] : [] };
      }
      return { rows: [] };
    }),
    release: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
  };
  const pool: OutboxPool = { connect: vi.fn(async () => client as any) };
  return { pool, events, consumed };
}

function ceoDb() {
  const calls: Array<{ sql: string; params: any[] }> = [];
  const rel = {
    id: 'r1', workspace_id: WS, src_type: 'mn.meeting', src_id: MEETING, dst_type: 'mn.decision', dst_id: 'd1',
    rel: 'decided_in', meeting_id: MEETING, status: 'active',
  };
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    if (sql.includes('ceo:l4-sub-load-relations')) return { rows: [rel] };
    if (sql.includes('ceo:l4-sub-load-scopes')) return { rows: [{ scope_id: SCOPE }] };
    return { rows: [], rowCount: 0 };
  });
  return { db: { query } as any, calls };
}

async function until(cond: () => boolean, ms = 1000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
}

const dirtyInserts = (calls: Array<{ sql: string }>) => calls.filter((c) => /INSERT INTO ceo_l4_dirty/.test(c.sql));

describe('P6.8 会议模块 → CEO 的 relation.changed 跨总线投递', () => {
  it('会议模块总线把 mn.relation.changed 写进 outbox，CEO 自己的总线收到后标记 dirty', async () => {
    const { pool, events, consumed } = memoryOutbox();
    const mnBus = createMeetingNotesEventBus(pool);
    const ceoBus = createOutboxEventBus({ consumerPrefix: 'ceo', pool, pollIntervalMs: 20, enableListen: false });
    const { db, calls } = ceoDb();
    registerCeoRelationDirtySubscriber({ db, eventBus: ceoBus });

    await emitRelationChanged({ eventBus: mnBus }, { workspaceId: WS, meetingIds: [MEETING], cause: 'stage2' });
    expect(events.map((e) => e.type)).toEqual(['mn.relation.changed']);
    expect(events[0].workspace_id).toBe(WS);

    await until(() => dirtyInserts(calls).length > 0);
    expect(dirtyInserts(calls)).toHaveLength(1);
    expect(dirtyInserts(calls)[0].params[0]).toBe(WS);
    expect(consumed.has('evt-1|ceo:mn.relation.changed')).toBe(true);
    await ceoBus.stop();
    await (mnBus as any).stop?.();
  });

  it('对照：进程内 LocalEventBus 发出的事件不进 outbox，CEO 收不到（修复前的线上状态）', async () => {
    const { pool, events } = memoryOutbox();
    const ceoBus = createOutboxEventBus({ consumerPrefix: 'ceo', pool, pollIntervalMs: 20, enableListen: false });
    const { db, calls } = ceoDb();
    registerCeoRelationDirtySubscriber({ db, eventBus: ceoBus });

    await emitRelationChanged({ eventBus: new LocalEventBus() }, { workspaceId: WS, meetingIds: [MEETING], cause: 'stage2' });
    await new Promise((r) => setTimeout(r, 100));
    expect(events).toHaveLength(0);
    expect(dirtyInserts(calls)).toHaveLength(0);
    await ceoBus.stop();
  });

  it('server.ts 的共享总线用 createMeetingNotesEventBus，不再用进程内 LocalEventBus', () => {
    const src = readFileSync(join(__dirname, '../../../src/server.ts'), 'utf8');
    expect(src).toMatch(/const sharedEventBus = createMeetingNotesEventBus\(\)/);
    expect(src).not.toMatch(/new LocalEventBus\(/);
  });
});

it('HTTP replica publishes reliably without LISTEN or polling and retains local fallback', async () => {
  vi.stubEnv('PIPELINE_HTTP_ONLY', 'true');
  const { pool, events } = memoryOutbox();
  const bus = createMeetingNotesEventBus(pool);
  const handler = vi.fn(async () => {});
  try {
    bus.subscribe('mn.relation.changed', handler);
    await bus.publish('mn.relation.changed', { cause: 'local' });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(pool.connect).not.toHaveBeenCalled();
    await bus.publish('mn.relation.changed', { workspaceId: WS });
    expect(events).toHaveLength(1);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(pool.connect).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllEnvs();
    await (bus as any).stop();
  }
});
