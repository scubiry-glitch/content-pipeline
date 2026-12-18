/**
 * ADR-005 G2.3 · workspace 串行锁 + 补导入重放（ADR §7.2）
 *
 * - WorkspaceLock：同一 workspace 的 Stage 2 串行；不同 workspace 并行；等待者按 meeting_date 升序获得锁
 *   （不是先来先得）；fn 抛错也会释放
 * - findReplayTargets：同 workspace、日期晚于本场、已对齐过（有 staged Stage 2 记录或 L2 边）、
 *   人物 / 原名 / 主体与本场有交集的会议，按日期升序，带上限
 * - loadPersistedSkeleton：从库里重建某场会议的 staged 骨架（localId → UUID），供重放使用
 * - replayAfterBackfill：逐场重放（日期升序），单场失败不影响其它，超过上限的记 truncated
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { WorkspaceLock } from '../../../src/modules/meeting-notes/runs/workspaceLock.js';
import {
  DEFAULT_REPLAY_MAX,
  replayMaxFromEnv,
  findReplayTargets,
  loadPersistedSkeleton,
  replayAfterBackfill,
} from '../../../src/modules/meeting-notes/runs/staged/stage2Replay.js';
import * as stagedRunner from '../../../src/modules/meeting-notes/runs/staged/stagedRunner.js';
import { PersonRoster } from '../../../src/modules/meeting-notes/runs/personRoster.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const M = '11111111-1111-1111-1111-111111111111';
const DATE = '2026-03-01T00:00:00.000Z';

const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('WorkspaceLock', () => {
  it('同一 key 串行，不同 key 并行', async () => {
    const lock = new WorkspaceLock();
    const log: string[] = [];
    let releaseA!: () => void;
    const a = lock.run('ws1', 1, () => new Promise<void>((r) => { log.push('a-start'); releaseA = () => { log.push('a-end'); r(); }; }));
    const b = lock.run('ws1', 2, async () => { log.push('b'); });
    const c = lock.run('ws2', 3, async () => { log.push('c'); });
    await tick();
    expect(log).toEqual(['a-start', 'c']);
    expect(lock.isLocked('ws1')).toBe(true);
    expect(lock.pending('ws1')).toBe(1);
    releaseA();
    await Promise.all([a, b, c]);
    expect(log).toEqual(['a-start', 'c', 'a-end', 'b']);
    expect(lock.isLocked('ws1')).toBe(false);
  });

  it('等待者按 priority（会议日期）升序获得锁，而不是先来先得', async () => {
    const lock = new WorkspaceLock();
    const order: number[] = [];
    let release!: () => void;
    const first = lock.run('ws', 100, () => new Promise<void>((r) => { release = r; }));
    await tick();
    const late = lock.run('ws', 300, async () => { order.push(300); });
    const early = lock.run('ws', 200, async () => { order.push(200); });
    const nan = lock.run('ws', Number.NaN, async () => { order.push(-1); });
    release();
    await Promise.all([first, late, early, nan]);
    expect(order).toEqual([200, 300, -1]);
  });

  it('fn 抛错时释放锁并把错误抛给调用方', async () => {
    const lock = new WorkspaceLock();
    await expect(lock.run('ws', 1, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(lock.isLocked('ws')).toBe(false);
    await expect(lock.run('ws', 1, async () => 42)).resolves.toBe(42);
  });
});

describe('replay 上限', () => {
  it('默认 5，可用 MN_STAGED_REPLAY_MAX 调整，0 表示关闭', () => {
    expect(DEFAULT_REPLAY_MAX).toBe(5);
    expect(replayMaxFromEnv({})).toBe(5);
    expect(replayMaxFromEnv({ MN_STAGED_REPLAY_MAX: '2' })).toBe(2);
    expect(replayMaxFromEnv({ MN_STAGED_REPLAY_MAX: '0' })).toBe(0);
    expect(replayMaxFromEnv({ MN_STAGED_REPLAY_MAX: '-3' })).toBe(5);
  });
});

describe('findReplayTargets', () => {
  it('SQL：同 workspace、日期晚于本场、已对齐、人物 / 原名 / 主体有交集，升序，取上限 +1 判断截断', async () => {
    const calls: Array<{ sql: string; params: any[] }> = [];
    const db = {
      query: vi.fn(async (sql: string, params: any[] = []) => {
        calls.push({ sql, params });
        return { rows: [
          { meeting_id: 'm2', meeting_date: '2026-04-01T00:00:00Z' },
          { meeting_id: 'm3', meeting_date: '2026-05-01T00:00:00Z' },
          { meeting_id: 'm4', meeting_date: '2026-06-01T00:00:00Z' },
        ] };
      }),
    } as any;
    const r = await findReplayTargets(db, {
      workspaceId: WS, meetingId: M, meetingDate: DATE,
      personIds: ['p1'], rawNames: ['老周'], entityIds: ['e1'], limit: 2,
    });
    expect(r.targets.map((t) => t.meetingId)).toEqual(['m2', 'm3']);
    expect(r.truncated).toBe(true);
    const sql = calls[0].sql;
    expect(sql).toMatch(/m\.workspace_id\s*=\s*\$1::uuid/);
    expect(sql).toMatch(/m\.meeting_date\s*>\s*\$2::timestamptz/);
    expect(sql).toMatch(/m\.id\s*<>\s*\$3/);
    expect(sql).toMatch(/stage2@/);
    expect(sql).toMatch(/mn_runs/);
    expect(sql).toMatch(/ORDER BY m\.meeting_date ASC/);
    expect(calls[0].params).toEqual([WS, DATE, M, ['p1'], ['老周'], ['e1'], 3]);
  });

  it('本场没有任何人物 / 主体 → 不查询，直接返回空', async () => {
    const db = { query: vi.fn() } as any;
    const r = await findReplayTargets(db, { workspaceId: WS, meetingId: M, meetingDate: DATE, personIds: [], rawNames: [], entityIds: [], limit: 5 });
    expect(r).toEqual({ targets: [], truncated: false });
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe('loadPersistedSkeleton', () => {
  it('只读 staged 来源的 active 节点，重编 localId 并给出 localId → 节点映射', async () => {
    const calls: string[] = [];
    const db = {
      query: vi.fn(async (sql: string) => {
        calls.push(sql);
        if (/FROM mn_decisions/.test(sql)) return { rows: [{ id: 'd1', title: '返点 3%', person_id: 'p1', raw_name: '王总', anchor_turns: [2] }] };
        if (/FROM mn_commitments/.test(sql)) return { rows: [{ id: 'c1', text: '签合同', person_id: null, raw_name: '老周', anchor_turns: [1, 3] }] };
        if (/FROM mn_assumptions/.test(sql)) return { rows: [{ id: 'a1', text: '渠道接受', anchor_turns: null }] };
        if (/FROM mn_open_questions/.test(sql)) return { rows: [{ id: 'q1', text: '华南?', person_id: null, raw_name: null, anchor_turns: [4] }] };
        return { rows: [] };
      }),
    } as any;
    const r = await loadPersistedSkeleton(db, M);
    for (const s of calls) {
      expect(s).toMatch(/source = 'staged'/);
      expect(s).toMatch(/node_status = 'active'/);
    }
    expect(r.ids).toEqual({
      D01: { type: 'mn.decision', id: 'd1' },
      C01: { type: 'mn.commitment', id: 'c1' },
      A01: { type: 'mn.assumption', id: 'a1' },
      Q01: { type: 'mn.question', id: 'q1' },
    });
    const sk = r.resolved.skeleton;
    expect(sk.decisions[0]).toMatchObject({ localId: 'D01', title: '返点 3%', proposer: { name: '王总', personId: 'p1' }, anchorTurns: [2] });
    expect(sk.commitments[0]).toMatchObject({ localId: 'C01', owner: { name: '老周', personId: null }, anchorTurns: [1, 3] });
    expect(sk.assumptions[0].anchorTurns).toEqual([]);
    expect(sk.openQuestions[0].owner).toBeNull();
  });
});

describe('replayAfterBackfill', () => {
  const anchor = { meetingId: M, workspaceId: WS, meetingDate: DATE, personIds: ['p1'], rawNames: [], entityIds: [], entityNames: [], scopeIds: [], texts: [] };

  function targetsDb(rows: any[]) {
    return { query: vi.fn(async () => ({ rows })) } as any;
  }

  it('没有更晚的已对齐会议 → 不重放', async () => {
    const replayOne = vi.fn();
    const r = await replayAfterBackfill({ db: targetsDb([]) } as any, { anchor, runId: 'r' }, { replayOne });
    expect(replayOne).not.toHaveBeenCalled();
    expect(r).toMatchObject({ targets: 0, replayed: [], truncated: false });
  });

  it('按日期升序逐场重放；单场失败不影响其它；上限之外记 truncated', async () => {
    const rows = [
      { meeting_id: 'm2', meeting_date: '2026-04-01T00:00:00Z' },
      { meeting_id: 'm3', meeting_date: '2026-05-01T00:00:00Z' },
      { meeting_id: 'm4', meeting_date: '2026-06-01T00:00:00Z' },
    ];
    const order: string[] = [];
    const replayOne = vi.fn(async (_deps: any, a: { meetingId: string }) => {
      order.push(a.meetingId);
      if (a.meetingId === 'm2') throw new Error('bad');
      return { stats: { edges: 3 }, skipped: null, errors: [] } as any;
    });
    const r = await replayAfterBackfill({ db: targetsDb(rows) } as any, { anchor, runId: 'r', max: 2 }, { replayOne });
    expect(order).toEqual(['m2', 'm3']);
    expect(r.truncated).toBe(true);
    expect(r.replayed).toEqual([
      { meetingId: 'm2', edges: 0, error: 'bad' },
      { meetingId: 'm3', edges: 3 },
    ]);
  });

  it('上限为 0 → 关闭重放', async () => {
    const db = targetsDb([{ meeting_id: 'm2', meeting_date: '2026-04-01T00:00:00Z' }]);
    const replayOne = vi.fn();
    const r = await replayAfterBackfill({ db } as any, { anchor, runId: 'r', max: 0 }, { replayOne });
    expect(db.query).not.toHaveBeenCalled();
    expect(replayOne).not.toHaveBeenCalled();
    expect(r.targets).toBe(0);
  });
});

describe('stagedRunner · Stage 2 走 workspace 锁', () => {
  it.each(['laptop-worker', 'volcano-beijing'])('%s 仅在授权范围内对账、串行对齐与重放', async worker => {
    vi.stubEnv('WORKER_EXCHANGE_TARGET', worker);
    vi.stubEnv('MN_STAGED_SUMMARY', '1');
    const runId = '22222222-2222-4222-8222-222222222222';
    const sqls: Array<{ sql: string; params: any[] }> = [];
    const query = vi.fn(async (sql: string, params: any[] = []) => {
      sqls.push({ sql, params });
      if (/FROM assets/i.test(sql) && /content IS NOT NULL/.test(sql)) {
        return { rows: [{ id: M, title: 't', content: '张三：好的。', metadata: {}, workspace_id: WS }] };
      }
      if (/FROM v_mn_meeting\s+WHERE id/i.test(sql)) return { rows: [{ meeting_date: DATE, workspace_id: WS }] };
      if (sql.includes("jsonb_build_object('qualityGate'") && params[0] === runId && params[2] === M && params[3] === WS) {
        return { rows: [{ id: runId }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    vi.spyOn(PersonRoster, 'build').mockRejectedValue(new Error('no roster'));
    const spy = vi.spyOn(stagedRunner.stage2WorkspaceLock, 'run');
    const deps: any = {
      db: { query },
      llm: { complete: vi.fn(), completeWithSystem: vi.fn().mockResolvedValue('{}') },
      embedding: { embed: vi.fn(), embedBatch: vi.fn() },
    };
    await stagedRunner.runStagedMode(deps, { runId, meetingId: M, writeStep: async () => {} });
    const receipt = sqls.find(x => x.sql.includes("jsonb_build_object('qualityGate'"));
    expect(Object.keys(JSON.parse(receipt!.params[1]).checks).sort()).toEqual(['beliefs', 'participants', 'tensions', 'title', 'topics']);
    if (worker === 'volcano-beijing') {
      expect(spy).not.toHaveBeenCalled();
      expect(sqls.some(x => x.sql.includes('mn_meeting_same_as'))).toBe(false);
      const updates = sqls.filter(x => x.sql.includes('UPDATE mn_runs')).map(x => x.params[1]).join('');
      expect(updates).toContain('"summaryReconcile":{"skipped":"explicit-meeting-only"}');
      expect(updates).toContain('"stage2":{"skipped":"explicit-meeting-only"}');
      return;
    }
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe(WS);
    expect(spy.mock.calls[0][1]).toBe(new Date(DATE).getTime());
    const metas = sqls.filter((x) => /UPDATE mn_runs/i.test(x.sql) && /staged/.test(x.sql)).map((x) => JSON.parse(x.params[1]));
    const s2 = metas.find((m) => m.stage2)!.stage2;
    expect(s2.replay).toMatchObject({ targets: 0, replayed: [] });
  });
});
