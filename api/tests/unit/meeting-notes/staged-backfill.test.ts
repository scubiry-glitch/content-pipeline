/**
 * ADR-005 G4.4 · 历史回填脚本（ADR §8「一键 / 手动」档、§14.5）
 *
 * - parseBackfillArgs：必须给 workspace + limit + mode；limit 有硬上限；默认 dry-run
 * - estimateMeeting / estimateBackfill：按字数估算调用数 / token / 成本（l3 档 0 调用）
 * - selectBackfillTargets：workspace 必须、scope / 会议 id / 日期过滤、按 meeting_date 升序、
 *   l1 默认跳过已用当前 prompt 版本跑过的会议、stage2 只选有 L1 的会议
 * - runBackfill：dry-run 不调用任何执行器；execute 分批 + 限流（批内间隔 / 批间暂停）、
 *   按日期升序、token 预算触顶停止、连续失败 3 次中止；l3 只刷新一次 workspace
 */
import { describe, it, expect, vi } from 'vitest';
import {
  BACKFILL_HARD_LIMIT,
  parseBackfillArgs,
  estimateMeeting,
  estimateBackfill,
  selectBackfillTargets,
  planBatches,
  runBackfill,
  renderBackfillPlan,
  type BackfillTarget,
} from '../../../src/modules/meeting-notes/runs/staged/backfill.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const SCOPE = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const M1 = '11111111-1111-1111-1111-111111111111';
const M2 = '22222222-2222-2222-2222-222222222222';

const t = (id: string, date: string, chars = 20000): BackfillTarget => ({ meetingId: id, title: id.slice(0, 4), meetingDate: date, chars });

describe('parseBackfillArgs', () => {
  it('缺 workspace / limit / mode 时报错（不允许对全量数据执行）', () => {
    expect(() => parseBackfillArgs(['--mode', 'l1', '--limit', '3'])).toThrow(/workspace/);
    expect(() => parseBackfillArgs(['--mode', 'l1', '--workspace', WS])).toThrow(/limit/);
    expect(() => parseBackfillArgs(['--workspace', WS, '--limit', '3'])).toThrow(/mode/);
    expect(() => parseBackfillArgs(['--mode', 'x', '--workspace', WS, '--limit', '3'])).toThrow(/mode/);
    expect(() => parseBackfillArgs(['--mode', 'l1', '--workspace', 'not-a-uuid', '--limit', '3'])).toThrow(/workspace/);
  });

  it('limit 必须是 1..硬上限的整数', () => {
    expect(() => parseBackfillArgs(['--mode', 'l1', '--workspace', WS, '--limit', '0'])).toThrow(/limit/);
    expect(() => parseBackfillArgs(['--mode', 'l1', '--workspace', WS, '--limit', String(BACKFILL_HARD_LIMIT + 1)])).toThrow(/limit/);
    expect(() => parseBackfillArgs(['--mode', 'l1', '--workspace', WS, '--limit', 'all'])).toThrow(/limit/);
  });

  it('默认 dry-run，批大小 / 限流有默认值；--execute 才执行', () => {
    const o = parseBackfillArgs(['--mode', 'stage2', '--workspace', WS, '--limit', '5']);
    expect(o.execute).toBe(false);
    expect(o.mode).toBe('stage2');
    expect(o.limit).toBe(5);
    expect(o.batchSize).toBeGreaterThanOrEqual(1);
    expect(o.sleepMs).toBeGreaterThan(0);
    expect(o.batchPauseMs).toBeGreaterThan(0);
    expect(o.replay).toBe(false);
    expect(o.force).toBe(false);
    const e = parseBackfillArgs(['--mode', 'l1', '--workspace', WS, '--limit', '2', '--execute', '--scope', SCOPE,
      '--meetings', `${M1},${M2}`, '--batch-size', '1', '--sleep-ms', '0', '--since', '2026-01-01', '--max-tokens', '100000']);
    expect(e.execute).toBe(true);
    expect(e.scopeId).toBe(SCOPE);
    expect(e.meetingIds).toEqual([M1, M2]);
    expect(e.batchSize).toBe(1);
    expect(e.sleepMs).toBe(0);
    expect(e.since).toBe('2026-01-01');
    expect(e.maxTokens).toBe(100000);
  });

  it('会议 id 数超过 limit 时报错', () => {
    expect(() => parseBackfillArgs(['--mode', 'l1', '--workspace', WS, '--limit', '1', '--meetings', `${M1},${M2}`])).toThrow(/limit/);
  });
});

describe('estimate', () => {
  it('l1 档：调用数随分段增加；stage2 档 1 次；l3 档 0', () => {
    const short = estimateMeeting(10000, 'l1');
    const long = estimateMeeting(60000, 'l1');
    expect(short.calls).toBeGreaterThanOrEqual(7); // Stage1 ×1 + Stage4 修复 + Stage2 + Stage3 ×4 + Stage5
    expect(long.calls).toBeGreaterThan(short.calls);
    expect(long.inputTokens).toBeGreaterThan(short.inputTokens);
    expect(estimateMeeting(60000, 'stage2').calls).toBe(1);
    expect(estimateMeeting(60000, 'l3')).toEqual({ calls: 0, inputTokens: 0, outputTokens: 0 });
  });

  it('汇总 + 成本按单价换算（单价可用 env 覆盖）', () => {
    const e = estimateBackfill([t(M1, '2026-01-01', 10000), t(M2, '2026-02-01', 30000)], 'l1', {
      MN_BACKFILL_PRICE_IN_PER_M: '1',
      MN_BACKFILL_PRICE_OUT_PER_M: '2',
    });
    expect(e.meetings).toBe(2);
    expect(e.chars).toBe(40000);
    expect(e.calls).toBe(estimateMeeting(10000, 'l1').calls + estimateMeeting(30000, 'l1').calls);
    expect(e.cost.total).toBeCloseTo(e.inputTokens / 1e6 * 1 + e.outputTokens / 1e6 * 2, 6);
    expect(renderBackfillPlan({ mode: 'l1', execute: false, targets: [], estimate: e, matched: 2, skipped: {} })).toMatch(/dry-run/);
  });
});

describe('selectBackfillTargets', () => {
  it('SQL：workspace 必须、scope / 会议 id 过滤、meeting_date 升序、limit；l1 默认跳过已跑过当前版本的会议', async () => {
    const calls: Array<{ sql: string; params: any[] }> = [];
    const db = {
      query: vi.fn(async (sql: string, params: any[]) => {
        calls.push({ sql, params });
        if (/count\(\*\)/i.test(sql)) return { rows: [{ matched: 7, done: 2, no_l1: 1 }] };
        return { rows: [
          { meeting_id: M1, title: 'a', meeting_date: new Date('2026-01-01'), chars: 1000 },
          { meeting_id: M2, title: 'b', meeting_date: new Date('2026-02-01'), chars: 2000 },
        ] };
      }),
    };
    const r = await selectBackfillTargets(db as any, {
      mode: 'l1', workspaceId: WS, scopeId: SCOPE, meetingIds: [M1, M2], limit: 2, force: false,
    } as any);
    expect(r.targets.map((x) => x.meetingId)).toEqual([M1, M2]);
    expect(r.targets[0].meetingDate).toBe('2026-01-01T00:00:00.000Z');
    expect(r.matched).toBe(7);
    expect(r.skipped).toMatchObject({ alreadyDone: 2 });
    const list = calls.find((c) => !/count\(\*\)/i.test(c.sql))!;
    expect(list.sql).toMatch(/workspace_id = \$1::uuid/);
    expect(list.sql).toMatch(/mn_scope_members/);
    expect(list.sql).toMatch(/ORDER BY m\.meeting_date ASC/);
    expect(list.sql).toMatch(/LIMIT/);
    expect(list.params[0]).toBe(WS);
    expect(list.params).toContain(SCOPE);
    expect(list.params).toContain(2);
    expect(list.sql).toMatch(/stage1@/); // 跳过已用当前 Stage 1 版本跑过的
  });

  it('stage2 档只选已有 staged L1 节点的会议；--force 时 l1 不跳过', async () => {
    const seen: string[] = [];
    const db = { query: vi.fn(async (sql: string) => { seen.push(sql); return { rows: /count\(\*\)/i.test(sql) ? [{ matched: 0 }] : [] }; }) };
    await selectBackfillTargets(db as any, { mode: 'stage2', workspaceId: WS, limit: 3 } as any);
    expect(seen.some((s) => !/count\(\*\)/i.test(s) && /source = 'staged'/.test(s))).toBe(true);
    seen.length = 0;
    await selectBackfillTargets(db as any, { mode: 'l1', workspaceId: WS, limit: 3, force: true } as any);
    expect(seen.some((s) => !/count\(\*\)/i.test(s) && /stage1@/.test(s))).toBe(false);
  });
});

describe('planBatches', () => {
  it('按批切分且保持顺序', () => {
    expect(planBatches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(planBatches([], 3)).toEqual([]);
  });
});

describe('runBackfill', () => {
  const baseOpts = {
    workspaceId: WS, limit: 5, batchSize: 2, sleepMs: 10, batchPauseMs: 100,
    execute: true, force: false, replay: false, maxTokens: null,
  };
  const targets = [t(M2, '2026-02-01'), t(M1, '2026-01-01'), t('33333333-3333-3333-3333-333333333333', '2026-03-01')];
  const select = async () => ({ targets, matched: 3, skipped: {} });

  it('dry-run：只出计划，不调用任何执行器', async () => {
    const runL1 = vi.fn();
    const r = await runBackfill({ db: {} } as any, { ...baseOpts, mode: 'l1', execute: false } as any, { select, runL1, sleep: vi.fn() });
    expect(runL1).not.toHaveBeenCalled();
    expect(r.executed).toBe(false);
    expect(r.estimate.meetings).toBe(3);
    expect(r.results).toEqual([]);
  });

  it('execute：按 meeting_date 升序、分批、批内间隔 + 批间暂停', async () => {
    const order: string[] = [];
    const sleeps: number[] = [];
    const runL1 = vi.fn(async (_d: any, tg: BackfillTarget) => { order.push(tg.meetingId); return { ok: true, calls: 7, inputTokens: 100, outputTokens: 10 }; });
    const r = await runBackfill({ db: {} } as any, { ...baseOpts, mode: 'l1' } as any, {
      select, runL1, sleep: async (ms: number) => { sleeps.push(ms); },
    });
    expect(order).toEqual([M1, M2, '33333333-3333-3333-3333-333333333333']);
    // 批 1：[M1, M2] 之间 sleep 10；批间 100；批 2 只有 1 场
    expect(sleeps).toEqual([10, 100]);
    expect(r.results.every((x) => x.ok)).toBe(true);
    expect(r.usage).toEqual({ calls: 21, inputTokens: 300, outputTokens: 30 });
  });

  it('token 预算触顶后停止，剩余会议标为 skipped', async () => {
    const runL1 = vi.fn(async () => ({ ok: true, calls: 7, inputTokens: 600, outputTokens: 0 }));
    const r = await runBackfill({ db: {} } as any, { ...baseOpts, mode: 'l1', maxTokens: 1000 } as any, { select, runL1, sleep: async () => {} });
    expect(runL1).toHaveBeenCalledTimes(2);
    expect(r.stoppedReason).toMatch(/预算|budget/);
    expect(r.results.filter((x) => x.skipped)).toHaveLength(1);
  });

  it('连续失败 3 次中止；单场失败不影响后续', async () => {
    const many = [1, 2, 3, 4, 5].map((i) => t(`${i}${'1'.repeat(7)}-1111-1111-1111-111111111111`, `2026-0${i}-01`));
    let n = 0;
    const runStage2 = vi.fn(async () => { n++; if (n === 1) return { ok: true, calls: 1, inputTokens: 1, outputTokens: 1 }; throw new Error('provider 429'); });
    const r = await runBackfill({ db: {} } as any, { ...baseOpts, mode: 'stage2', batchSize: 10 } as any, {
      select: async () => ({ targets: many, matched: 5, skipped: {} }), runStage2, sleep: async () => {},
    });
    expect(runStage2).toHaveBeenCalledTimes(4);
    expect(r.results.filter((x) => x.error)).toHaveLength(3);
    expect(r.stoppedReason).toMatch(/连续失败/);
  });

  it('l3 档：workspace 只刷新一次，不调用 LLM 执行器', async () => {
    const runL3 = vi.fn(async () => ({ ok: true, calls: 0, inputTokens: 0, outputTokens: 0, detail: { nodes: 5 } }));
    const runL1 = vi.fn();
    const r = await runBackfill({ db: {} } as any, { ...baseOpts, mode: 'l3' } as any, { select, runL1, runL3, sleep: async () => {} });
    expect(runL3).toHaveBeenCalledTimes(1);
    expect((runL3.mock.calls[0] as any[])[1].map((x: BackfillTarget) => x.meetingId)).toEqual([M1, M2, '33333333-3333-3333-3333-333333333333']);
    expect(runL1).not.toHaveBeenCalled();
    expect(r.usage.calls).toBe(0);
  });
});
