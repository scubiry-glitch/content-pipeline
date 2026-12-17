/** ADR-006 阶段 2a：故事线重整任务——快照落库、变更日志、调度 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const cronState = vi.hoisted(() => ({ expr: '', tick: null as null | (() => Promise<void>) }));
vi.mock('node-cron', () => ({
  default: {
    validate: () => true,
    schedule: (expr: string, fn: () => Promise<void>) => {
      cronState.expr = expr;
      cronState.tick = fn;
      return { stop: vi.fn() };
    },
  },
}));

import { runStorylineReorg, readReorgEvents } from '../../../src/modules/content-library/storylines/reorgJob.js';
import {
  DEFAULT_REORG_CRON,
  runReorgAll,
  startStorylineReorgScheduler,
} from '../../../src/modules/content-library/storylines/reorgScheduler.js';

const WS = '61307c1b-f493-45d2-803d-1250ad26c14c';
type Call = { sql: string; params: unknown[] };

function fakeDb(opts: { ready?: boolean; prev?: object[]; history?: boolean } = {}) {
  const calls: Call[] = [];
  const db = {
    calls,
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (sql.includes("to_regclass('content_storyline_membership')")) return { rows: [{ ready: opts.ready ?? true }] };
      if (sql.includes('content_storyline_confirmed_goals')) return { rows: [{ ready: false }] };
      if (sql.includes('SELECT line_key')) return { rows: opts.prev ?? [] };
      if (sql.includes('EXISTS (SELECT 1 FROM content_storyline_reorg_events')) return { rows: [{ any: opts.history ?? false }] };
      return { rows: [], rowCount: 0 };
    },
  };
  return db;
}
const line = (key: string, label: string, ids: string[]) => ({
  key, label, members: ids.map((id) => ({ kind: 'meeting_question' as const, id, origins: ['route:x'], memberIds: ['m'] })),
});
const load = (lines: ReturnType<typeof line>[]) => async () => ({ lines });
const writes = (db: ReturnType<typeof fakeDb>) =>
  db.calls.filter((c) => /^\s*(INSERT|DELETE|UPDATE)/i.test(c.sql)).map((c) => c.sql.trim().split(/\s+/).slice(0, 3).join(' '));
const NOW = new Date('2026-12-10T17:45:00Z');

describe('runStorylineReorg', () => {
  it('首次运行 = 建立基线：写快照，不写变更日志', async () => {
    const db = fakeDb();
    const r = await runStorylineReorg(db, WS, { trigger: 'cron', apply: true, now: NOW, load: load([line('route:a', 'A', ['q1', 'q2'])]) });
    expect(r).toMatchObject({ baseline: true, applied: true, lines: 1, members: 2, events: [] });
    expect(r.counts).toMatchObject({ baseline: 1, lines: 1, members: 2, joined: 0 });
    expect(writes(db)).toEqual(['DELETE FROM content_storyline_membership', 'INSERT INTO content_storyline_membership']);
    const upsert = db.calls.find((c) => c.sql.includes('INSERT INTO content_storyline_membership'))!;
    expect(JSON.parse(upsert.params[1] as string)).toEqual([
      { line_key: 'route:a', line_label: 'A', member_kind: 'meeting_question', member_id: 'q1', reason: 'rule' },
      { line_key: 'route:a', line_label: 'A', member_kind: 'meeting_question', member_id: 'q2', reason: 'rule' },
    ]);
    expect(upsert.params[2]).toEqual(NOW);
  });

  it('之后的运行：与上次快照比对，写变更日志并替换快照', async () => {
    const prev = [
      { line_key: 'route:a', line_label: 'A', member_kind: 'meeting_question', member_id: 'q1', reason: 'rule' },
      { line_key: 'route:a', line_label: 'A', member_kind: 'meeting_question', member_id: 'q2', reason: 'rule' },
    ];
    const db = fakeDb({ prev });
    const r = await runStorylineReorg(db, WS, { trigger: 'manual', apply: true, now: NOW, load: load([line('route:a', 'A', ['q1', 'q3'])]) });
    expect(r.baseline).toBe(false);
    expect(r.counts).toMatchObject({ baseline: 0, joined: 1, left: 1, moved: 0, linesAdded: 0, linesRemoved: 0 });
    expect(writes(db)).toEqual([
      'INSERT INTO content_storyline_reorg_events',
      'DELETE FROM content_storyline_membership',
      'INSERT INTO content_storyline_membership',
    ]);
    const ins = db.calls.find((c) => c.sql.includes('INSERT INTO content_storyline_reorg_events'))!;
    expect(ins.params.slice(2)).toEqual([NOW, 'manual']);
    expect(JSON.parse(ins.params[1] as string).map((e: { event: string; member_id: string }) => [e.event, e.member_id])).toEqual([
      ['member_left', 'q2'],
      ['member_joined', 'q3'],
    ]);
  });

  it('快照为空但有过日志（线全没了又回来）→ 不是基线', async () => {
    const db = fakeDb({ prev: [], history: true });
    const r = await runStorylineReorg(db, WS, { trigger: 'cron', apply: true, now: NOW, load: load([line('route:a', 'A', ['q1'])]) });
    expect(r.baseline).toBe(false);
    expect(r.counts).toMatchObject({ linesAdded: 1, joined: 1 });
  });

  it('写入前加工作区级事务锁，避免定时与手动并发重复记日志', async () => {
    const db = fakeDb();
    await runStorylineReorg(db, WS, { trigger: 'cron', apply: true, now: NOW, load: load([]) });
    const lock = db.calls.findIndex((c) => c.sql.includes('pg_advisory_xact_lock'));
    const read = db.calls.findIndex((c) => c.sql.includes('SELECT line_key'));
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(lock).toBeLessThan(read);
  });

  it('预演（apply=false）只算不写', async () => {
    const db = fakeDb({ prev: [{ line_key: 'route:a', line_label: 'A', member_kind: 'meeting_question', member_id: 'q1', reason: 'rule' }] });
    const r = await runStorylineReorg(db, WS, { trigger: 'cli', apply: false, now: NOW, load: load([line('route:a', 'A', ['q2'])]) });
    expect(r.applied).toBe(false);
    expect(r.counts).toMatchObject({ joined: 1, left: 1 });
    expect(writes(db)).toEqual([]);
  });

  it('表还没建（033 未执行）：预演照常当基线，写入则报错', async () => {
    const dry = await runStorylineReorg(fakeDb({ ready: false }), WS, { trigger: 'cli', apply: false, now: NOW, load: load([line('route:a', 'A', ['q1'])]) });
    expect(dry.baseline).toBe(true);
    await expect(
      runStorylineReorg(fakeDb({ ready: false }), WS, { trigger: 'cron', apply: true, now: NOW, load: load([]) }),
    ).rejects.toThrow(/033/);
  });
});

describe('readReorgEvents', () => {
  it('按天数与条数读日志，最新在前', async () => {
    const db = fakeDb();
    await readReorgEvents(db, WS, { days: 7, limit: 50 });
    const q = db.calls.at(-1)!;
    expect(q.sql).toMatch(/FROM content_storyline_reorg_events/);
    expect(q.sql).toMatch(/ORDER BY run_at DESC/);
    expect(q.params).toEqual([WS, 7, 50]);
  });
});

describe('调度', () => {
  beforeEach(() => {
    cronState.expr = '';
    cronState.tick = null;
  });

  it('逐个工作区跑，一个失败不影响其他，并记错误', async () => {
    const run = vi.fn(async (ws: string) => {
      if (ws === 'w2') throw new Error('boom');
      return { counts: {} };
    });
    const logError = vi.fn();
    const query = vi.fn(async () => ({ rows: [{ id: 'w1' }, { id: 'w2' }, { id: 'w3' }] }));
    const res = await runReorgAll({ query, withWorkspace: vi.fn() as never, logError, run });
    expect(run.mock.calls.map((c) => [c[0], c[1]])).toEqual([['w1', 'cron'], ['w2', 'cron'], ['w3', 'cron']]);
    expect(res).toEqual({ workspaces: 3, failed: 1 });
    expect(logError).toHaveBeenCalledTimes(1);
    expect(logError.mock.calls[0][1]).toMatch(/w2/);
  });

  it('生长补偿异常仍跑快照，两项都失败的工作区只计一次', async () => {
    const query = vi.fn(async () => ({ rows: [{ id: 'w1' }, { id: 'w2' }] }));
    const withWorkspace = vi.fn().mockRejectedValue(new Error('growth'));
    const run = vi.fn().mockRejectedValueOnce(new Error('snapshot')).mockResolvedValueOnce({});
    const logError = vi.fn();
    expect(await runReorgAll({ query, withWorkspace, logError, run })).toEqual({ workspaces: 2, failed: 2 });
    expect(run).toHaveBeenCalledTimes(2);
    expect(logError).toHaveBeenCalledTimes(3);
  });

  it('重整跑完接着跑 after（分组建议）；after 出错只记日志', async () => {
    const order: string[] = [];
    const run = vi.fn(async () => { order.push('reorg'); return { counts: {} }; });
    const after = vi.fn(async () => { order.push('after'); throw new Error('suggest boom'); });
    const logError = vi.fn();
    const query = vi.fn(async () => ({ rows: [{ id: 'w1' }] }));
    startStorylineReorgScheduler({ query, withWorkspace: vi.fn() as never, logError, run, after });
    await cronState.tick!();
    expect(order).toEqual(['reorg', 'after']);
    expect(logError).toHaveBeenCalledWith(expect.any(Error), expect.stringMatching(/重整之后/));
  });

  it('默认 04:45（服务器本地时区）；上一轮没跑完时跳过本轮', async () => {
    let release!: () => void;
    const run = vi.fn(() => new Promise<{ counts: object }>((r) => { release = () => r({ counts: {} }); }));
    const query = vi.fn(async () => ({ rows: [{ id: 'w1' }] }));
    startStorylineReorgScheduler({ query, withWorkspace: vi.fn() as never, logError: vi.fn(), run });
    expect(DEFAULT_REORG_CRON).toBe('45 4 * * *');
    expect(cronState.expr).toBe('45 4 * * *');
    const first = cronState.tick!();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    await cronState.tick!();
    expect(run).toHaveBeenCalledTimes(1);
    release();
    await first;
  });
});
