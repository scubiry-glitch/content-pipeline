/**
 * ADR-005 G0.4 · 历史查询修正
 *
 * - loadScopeDecisionHistory：只取 meeting_date < 本场日期的决策；meeting 级运行改为取该会议
 *   所属的 scope（经 mn_scope_members），没有 scope 时按 workspace 取；永远不跨 workspace。
 * - scope 为 null / library 时的合并（openQuestions / riskHeat / reusableJudgments）补 workspace 过滤。
 * - composeAnalysis 的 risks 兜底（scope_id IS NULL）补 workspace 过滤。
 */
import { describe, it, expect, vi } from 'vitest';
import { loadScopeDecisionHistory } from '../../../src/modules/meeting-notes/axes/registry.js';
import { computeOpenQuestions } from '../../../src/modules/meeting-notes/axes/projects/openQuestionsComputer.js';
import { computeRiskHeat } from '../../../src/modules/meeting-notes/axes/projects/riskHeatComputer.js';
import { computeReusableJudgments } from '../../../src/modules/meeting-notes/axes/knowledge/reusableJudgmentsComputer.js';
import { composeAnalysisFromAxes } from '../../../src/modules/meeting-notes/runs/composeAnalysis.js';

const M = '11111111-1111-1111-1111-111111111111';
const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const SCOPE = 'e4e4e4e4-e4e4-e4e4-e4e4-e4e4e4e4e4e4';
const DATE = '2026-05-01T00:00:00.000Z';

function historyDb(opts: { scopes: string[]; decisions: any[] }) {
  const calls: Array<{ sql: string; params: any[] }> = [];
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    if (/FROM v_mn_meeting/i.test(sql) && !/mn_decisions/i.test(sql)) {
      return { rows: [{ meeting_date: DATE, workspace_id: WS }] };
    }
    if (/FROM mn_scope_members/i.test(sql) && !/mn_decisions/i.test(sql)) {
      return { rows: opts.scopes.map((s) => ({ scope_id: s })) };
    }
    if (/FROM mn_decisions/i.test(sql)) return { rows: opts.decisions };
    return { rows: [] };
  });
  return { deps: { db: { query } } as any, calls };
}

describe('loadScopeDecisionHistory', () => {
  it('meeting 级运行：取会议所属 scope，按日期过滤并限定 workspace', async () => {
    const { deps, calls } = historyDb({
      scopes: [SCOPE],
      decisions: [
        { id: 'd2', title: '新', meeting_date: '2026-04-20T00:00:00Z' },
        { id: 'd1', title: '旧', meeting_date: '2026-03-01T00:00:00Z' },
      ],
    });
    const h = await loadScopeDecisionHistory(deps, { meetingId: M, scopeId: M, scopeKind: 'meeting' });
    const dSql = calls.find((c) => /FROM mn_decisions/.test(c.sql))!;
    expect(dSql.sql).toMatch(/meeting_date\s*<\s*\$\d/);
    expect(dSql.sql).toMatch(/workspace_id\s*=\s*\$\d/);
    expect(dSql.sql).toMatch(/node_status = 'active'/);
    expect(dSql.params).toContain(DATE);
    expect(dSql.params).toContain(WS);
    expect(dSql.params).toContainEqual([SCOPE]);
    // 时间升序，标签按升序编号
    expect(h.map((x) => [x.label, x.id])).toEqual([['D01', 'd1'], ['D02', 'd2']]);
    expect(h[0].date).toBe('2026-03-01');
  });

  it('meeting 级运行且会议没有 scope：按 workspace 取（scope 参数为 null）', async () => {
    const { deps, calls } = historyDb({ scopes: [], decisions: [] });
    await loadScopeDecisionHistory(deps, { meetingId: M, scopeId: M, scopeKind: 'meeting' });
    const dSql = calls.find((c) => /FROM mn_decisions/.test(c.sql))!;
    expect(dSql.params).toContain(null);
    expect(dSql.params).toContain(WS);
  });

  it('project scope 运行：直接用该 scope，不查会议归属', async () => {
    const { deps, calls } = historyDb({ scopes: ['other'], decisions: [] });
    await loadScopeDecisionHistory(deps, { meetingId: M, scopeId: SCOPE, scopeKind: 'project' });
    expect(calls.some((c) => /FROM mn_scope_members/.test(c.sql) && !/mn_decisions/.test(c.sql))).toBe(false);
    const dSql = calls.find((c) => /FROM mn_decisions/.test(c.sql))!;
    expect(dSql.params).toContainEqual([SCOPE]);
  });

  it('查不到本场会议（日期/ws 未知）时返回空，不做跨 workspace 查询', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const h = await loadScopeDecisionHistory({ db: { query } } as any, { meetingId: M, scopeId: M, scopeKind: 'meeting' });
    expect(h).toEqual([]);
    expect(query.mock.calls.some((c: any) => /FROM mn_decisions/.test(c[0]))).toBe(false);
  });
});

function computerDeps(llmItems: unknown[]) {
  const sqls: Array<{ sql: string; params: any[] }> = [];
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    sqls.push({ sql, params });
    if (/FROM assets/i.test(sql) && /SELECT/i.test(sql) && !/INSERT|UPDATE/i.test(sql)) {
      return { rows: [{ id: M, title: 't', content: '正文', metadata: {} }] };
    }
    return { rows: [], rowCount: 0 };
  });
  const deps: any = {
    db: { query },
    llm: { complete: vi.fn(), completeWithSystem: vi.fn().mockResolvedValue(JSON.stringify(llmItems)) },
    embedding: {},
    expertApplication: { resolveForMeetingKind: vi.fn(() => null), shouldSkipExpertAnalysis: vi.fn(() => false) },
  };
  return { deps, sqls };
}

describe('合并查找补 workspace 过滤', () => {
  it('openQuestions', async () => {
    const { deps, sqls } = computerDeps([{ text: '问题' }]);
    await computeOpenQuestions(deps, { meetingId: M });
    const s = sqls.find((x) => /^\s*SELECT[\s\S]*FROM mn_open_questions/i.test(x.sql))!;
    expect(s.sql).toMatch(/workspace_id IS NOT DISTINCT FROM \(SELECT workspace_id FROM assets WHERE id = \$3::text\)/);
    expect(s.params[2]).toBe(M);
  });

  it('riskHeat', async () => {
    const { deps, sqls } = computerDeps([{ text: '风险' }]);
    await computeRiskHeat(deps, { meetingId: M });
    const s = sqls.find((x) => /^\s*SELECT[\s\S]*FROM mn_risks/i.test(x.sql))!;
    expect(s.sql).toMatch(/workspace_id IS NOT DISTINCT FROM \(SELECT workspace_id FROM assets WHERE id = \$3::text\)/);
    expect(s.params[2]).toBe(M);
  });

  it('reusableJudgments', async () => {
    const { deps, sqls } = computerDeps([{ text: '判断' }]);
    await computeReusableJudgments(deps, { meetingId: M });
    const s = sqls.find((x) => /^\s*SELECT[\s\S]*FROM mn_judgments/i.test(x.sql))!;
    expect(s.sql).toMatch(/workspace_id IS NOT DISTINCT FROM \(SELECT workspace_id FROM assets WHERE id = \$2::text\)/);
    expect(s.params[1]).toBe(M);
  });

  it('会议摘要仅回填有本场来源的风险，风险本身不会生成分歧卡', async () => {
    const sqls: string[] = [];
    const db: any = { query: vi.fn(async (s: string) => {
      sqls.push(s);
      const rows = s.includes('FROM mn_risks r') ? [{ id: 'risk-1', text: '交付时间可能延后' }] : [];
      return { rows, rowCount: rows.length };
    }) };
    const analysis = await composeAnalysisFromAxes(db, M);
    const s = sqls.find((x) => /FROM mn_risks r/.test(x))!;
    expect(s).toMatch(/r\.workspace_id IS NOT DISTINCT FROM \(SELECT workspace_id FROM assets WHERE id = \$1::text\)/);
    expect(s).toContain("r.metadata->>'firstRaisedMeetingId' = $1::text");
    for (const key of ['meetingIds', 'mentioned_meeting_ids']) {
      expect(s).toContain(`r.metadata->'${key}' @> jsonb_build_array($1::text)`);
    }
    expect(s).toContain("origin.scope_kind = 'meeting' AND origin.scope_id = $1::uuid");
    expect(s).not.toMatch(/scope_id IS NULL|FROM mn_scope_members/i);
    expect(analysis.summary.risks).toEqual(['交付时间可能延后']);
    expect(analysis.consensus).toEqual([]);
  });
});
