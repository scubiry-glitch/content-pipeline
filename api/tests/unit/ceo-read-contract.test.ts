/**
 * ADR-005 G0.1 · CEO 读取契约
 *
 * CEO 多处查询引用了不存在的列/表（mn_commitments.scope_id/owner_name/status、
 * mn_judgments.kind/scope_id、mn_silence_signals.scope_id/created_at、mn_meetings、
 * mn_scope_memberships），错误被 try/catch 吞掉后指标退化为固定值。
 * 这里锁定：查询改读 L3 视图（v_commitment_ledger / v_judgment_reuse / v_mn_meeting），
 * scope 过滤用 `scope_ids && $n`，并且有数据时指标不再是兜底常量。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { computeResponsibilityClarity } from '../../src/modules/ceo/rooms/tower/aggregator.js';
import { classifyConflicts, computeFormationHealth } from '../../src/modules/ceo/rooms/war-room/aggregator.js';
import { listPromises, getBoardroomDashboard } from '../../src/modules/ceo/rooms/boardroom/service.js';
import { getTeamHeatmap } from '../../src/modules/ceo/rooms/tower/heatmap-service.js';
import { countRecentMeetings } from '../../src/modules/ceo/rooms/compass/service.js';
import { loadRecentJudgments } from '../../src/modules/ceo/pipelines/runHandlers.js';
import { CeoScheduler } from '../../src/modules/ceo/pipelines/scheduler.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const SCOPE = 'e4e4e4e4-e4e4-e4e4-e4e4-e4e4e4e4e4e4';

/** 不存在的列/表：出现即视为回归 */
const BAD_REFS: RegExp[] = [
  /\bmn_meetings\b/,
  /\bmn_scope_memberships\b/,
  /FROM\s+mn_commitments\b[\s\S]*\b(c\.)?(scope_id|owner_name|status)\b/,
  /FROM\s+mn_judgments\b[\s\S]*\b(kind|scope_id)\b/,
  /FROM\s+mn_silence_signals\b[\s\S]*(?<!sm\.)\b(scope_id|created_at)\b/,
];

function assertNoBadRefs(sql: string) {
  for (const re of BAD_REFS) expect(sql, `SQL 引用了不存在的列/表 ${re}:\n${sql}`).not.toMatch(re);
}

type Responder = (sql: string, params: unknown[]) => { rows: any[]; rowCount?: number } | undefined;

function makeDeps(respond: Responder = () => undefined) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    return respond(sql, params) ?? { rows: [], rowCount: 0 };
  });
  const deps: any = { db: { query }, llm: { isAvailable: () => false } };
  return { deps, calls };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('tower · computeResponsibilityClarity', () => {
  it('读 v_commitment_ledger，scope 过滤用 scope_ids && 数组参数', async () => {
    const { deps, calls } = makeDeps((sql) =>
      /v_commitment_ledger/.test(sql) ? { rows: [{ clear_n: 3, total: 4 }] } : undefined,
    );
    const v = await computeResponsibilityClarity(deps, WS, SCOPE);
    expect(v).toBe(0.75);
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toMatch(/FROM\s+v_commitment_ledger/);
    expect(calls[0].sql).toMatch(/scope_ids\s*&&\s*\$1::uuid\[\]/);
    expect(calls[0].params[0]).toEqual([SCOPE]);
    assertNoBadRefs(calls[0].sql);
  });

  it('无 scope 时传 null，并把 at_risk 也算作进行中', async () => {
    const { deps, calls } = makeDeps(() => ({ rows: [{ clear_n: 3, total: 3 }] }));
    await computeResponsibilityClarity(deps, WS);
    expect(calls[0].params[0]).toBeNull();
    expect(calls[0].sql).toMatch(/'at_risk'/);
  });
});

describe('war-room · classifyConflicts / computeFormationHealth', () => {
  it('judgments 读 v_judgment_reuse，silence 经 mn_scope_members + computed_at', async () => {
    const { deps, calls } = makeDeps((sql) => {
      if (/v_judgment_reuse/.test(sql)) return { rows: [{ build: 1, destructive: 0 }] };
      if (/mn_tensions/.test(sql)) return { rows: [{ constructive: 2, high_intensity: 0 }] };
      if (/mn_silence_signals/.test(sql)) return { rows: [{ n: 1 }] };
      return undefined;
    });
    const k = await classifyConflicts(deps, WS, SCOPE);
    expect(k).toEqual({ build: 3, destructive: 0, silent: 1, total: 4 });
    for (const c of calls) assertNoBadRefs(c.sql);
    const silenceSql = calls.find((c) => /mn_silence_signals/.test(c.sql))!.sql;
    expect(silenceSql).toMatch(/computed_at/);
    expect(silenceSql).toMatch(/mn_scope_members/);
  });

  it('有数据时 team 棱镜不再落到 0.72 兜底', async () => {
    const { deps } = makeDeps((sql) => {
      if (/mn_tensions/.test(sql)) return { rows: [{ constructive: 3, high_intensity: 0 }] };
      if (/mn_silence_signals/.test(sql)) return { rows: [{ n: 1 }] };
      return { rows: [{ build: 0, destructive: 0 }] };
    });
    expect(await computeFormationHealth(deps, WS, SCOPE)).toBe(0.75);
  });
});

describe('boardroom · mn 承诺', () => {
  it('listPromises 的 mn 源读 v_commitment_ledger 且 scope 有值时仍有 mn 行', async () => {
    const { deps, calls } = makeDeps((sql) =>
      /v_commitment_ledger/.test(sql)
        ? { rows: [{ id: 'c1', what: 'x', owner: '张三', source: 'mn' }] }
        : { rows: [] },
    );
    const r = await listPromises(deps, WS, { scopeIds: [SCOPE] });
    expect(r.items.some((i) => i.source === 'mn')).toBe(true);
    const mnSql = calls.find((c) => /v_commitment_ledger/.test(c.sql))!;
    expect(mnSql.sql).toMatch(/scope_ids\s*&&\s*\$1::uuid\[\]/);
    for (const c of calls) assertNoBadRefs(c.sql);
  });

  it('getBoardroomDashboard 的承诺统计读 v_commitment_ledger', async () => {
    const { deps, calls } = makeDeps((sql) =>
      /v_commitment_ledger/.test(sql) ? { rows: [{ status: 'in_progress', n: 2 }, { status: 'late', n: 1 }] } : { rows: [] },
    );
    const d = await getBoardroomDashboard(deps, WS, [SCOPE]);
    expect(d.promiseStats.in_progress).toBe(2);
    expect(d.promiseStats.late).toBe(1);
    for (const c of calls) assertNoBadRefs(c.sql);
  });
});

describe('tower · heatmap', () => {
  it('会议 scope 过滤用 mn_scope_members，承诺用 v_commitment_ledger', async () => {
    const { deps, calls } = makeDeps();
    await getTeamHeatmap(deps, WS, { scopeIds: [SCOPE] });
    for (const c of calls) assertNoBadRefs(c.sql);
    expect(calls.some((c) => /mn_scope_members/.test(c.sql))).toBe(true);
    const commitSql = calls.find((c) => /due_at/.test(c.sql))!.sql;
    expect(commitSql).toMatch(/v_commitment_ledger/);
    expect(commitSql).toMatch(/scope_ids\s*&&/);
  });
});

describe('compass · countRecentMeetings', () => {
  it('读 v_mn_meeting 而不是不存在的 mn_meetings', async () => {
    const { deps, calls } = makeDeps(() => ({ rows: [{ n: 4 }] }));
    expect(await countRecentMeetings(deps, WS)).toBe(4);
    expect(calls[0].sql).toMatch(/FROM\s+v_mn_meeting/);
    expect(calls[0].sql).toMatch(/meeting_date/);
    assertNoBadRefs(calls[0].sql);
  });
});

describe('g2 · loadRecentJudgments', () => {
  it('读 v_judgment_reuse（kind=domain），scope 走 scope_ids', async () => {
    const { deps, calls } = makeDeps(() => ({ rows: [{ kind: '战略', text: 't' }] }));
    const rows = await loadRecentJudgments(deps, SCOPE, WS);
    expect(rows).toEqual([{ kind: '战略', text: 't' }]);
    expect(calls[0].sql).toMatch(/FROM\s+v_judgment_reuse/);
    expect(calls[0].sql).toMatch(/scope_ids\s*&&\s*\$1::uuid\[\]/);
    expect(calls[0].params[0]).toEqual([SCOPE]);
    assertNoBadRefs(calls[0].sql);
  });
});

describe('scheduler · g5 去重', () => {
  it('去重条件查实际入队的 axis=panorama-aggregate', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 6, 21, 5)); // 周日 21:05（本地时间）
    const { deps, calls } = makeDeps(() => ({ rows: [{ '?column?': 1 }] }));
    const s = new CeoScheduler(deps);
    await (s as any).maybeWeeklyTick();
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toMatch(/axis\s*=\s*'panorama-aggregate'/);
    expect(calls[0].sql).not.toMatch(/axis\s*=\s*'g5'/);
  });
});

describe('G3.1 · CEO 只读 L3 视图（不再直接读承诺 / 判断原表）', () => {
  it('ceo/** 源码里没有 FROM mn_commitments / FROM mn_judgments；反事实查询过滤 retracted', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const root = join(__dirname, '../../src/modules/ceo');
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith('.ts')) files.push(p);
      }
    };
    walk(root);
    const offenders = files.filter((f) => /FROM\s+mn_(commitments|judgments)\b/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
    const prompts = readFileSync(join(root, 'prompts/index.ts'), 'utf8');
    expect(prompts.match(/node_status = 'active'/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });
});
