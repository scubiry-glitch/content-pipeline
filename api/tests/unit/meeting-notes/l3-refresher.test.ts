/**
 * ADR-005 G3.1 · 派生字段刷新器 + 完整 v_* 视图
 *
 * - l3/derivedRefresher.ts：缓存列只由刷新器按 active 边推导（§5.3），只刷新给定节点
 * - migration 042：补齐 §5.5 的 9 个视图；承诺 state 允许 'cancelled'
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DERIVED_RULES,
  refreshDerived,
  affectedNodesFromRelations,
  refreshWorkspace,
} from '../../../src/modules/meeting-notes/l3/derivedRefresher.js';

const MIG = join(__dirname, '../../../src/modules/meeting-notes/migrations/042-l3-views.sql');

describe('migration 042 · L3 视图', () => {
  const sql = readFileSync(MIG, 'utf8');
  it('补齐 §5.5 全部视图', () => {
    for (const v of [
      'v_commitment_ledger', 'v_decision_lineage', 'v_assumption_status', 'v_question_ledger', 'v_risk_heat',
      'v_judgment_reuse', 'v_person_reliability', 'v_entity_dossier', 'v_cross_axis_links',
    ]) {
      expect(sql).toMatch(new RegExp(`CREATE OR REPLACE VIEW ${v} AS`));
    }
  });
  it('视图只看 active 节点 / active 边；列名对齐 CEO（owner_name / status / kind / scope_ids）', () => {
    expect(sql).toMatch(/node_status = 'active'/);
    expect(sql).toMatch(/status = 'active'/);
    for (const c of ['owner_name', 'scope_ids', 'needs_review', 'weakest_assumption_grade', 'falsified_in_meeting',
      'affected_decisions', 'resolved_by', 'has_action', 'commit_kept_rate', 'evidence_count']) {
      expect(sql).toContain(c);
    }
  });
  it("承诺 state 允许 cancelled；无破坏性 DROP；附回滚；已登记", () => {
    expect(sql).toMatch(/mn_commitments_state_check/);
    expect(sql).toContain("'cancelled'");
    expect(sql).not.toMatch(/DROP\s+(TABLE|COLUMN)/i);
    expect(sql).toMatch(/回滚/);
    const src = readFileSync(join(__dirname, '../../../src/db/ensureMeetingNotesSchema.ts'), 'utf8');
    expect(src).toContain("'042-l3-views.sql'");
  });
});

function fakeDb(rowCount = 1) {
  const calls: Array<{ sql: string; params: any[] }> = [];
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    return { rows: [], rowCount };
  });
  return { db: { query } as any, calls };
}

describe('DERIVED_RULES', () => {
  it('按 §5.3 声明每类节点由哪些边推导', () => {
    expect(DERIVED_RULES['mn.commitment'].rels).toEqual(expect.arrayContaining(['progresses', 'completes', 'cancels']));
    expect(DERIVED_RULES['mn.decision'].rels).toEqual(expect.arrayContaining(['supersedes', 'based_on']));
    expect(DERIVED_RULES['mn.assumption'].rels).toEqual(expect.arrayContaining(['confirms', 'falsifies']));
    expect(DERIVED_RULES['mn.question'].rels).toEqual(expect.arrayContaining(['re_raises', 'resolves']));
    expect(DERIVED_RULES['mn.risk'].rels).toEqual(expect.arrayContaining(['same_as']));
    expect(DERIVED_RULES['mn.judgment'].rels).toEqual(expect.arrayContaining(['reuses']));
  });
});

describe('refreshDerived', () => {
  it('按类型分组，每类一条 UPDATE，只刷新给定 id；不认识的类型（meeting / entity）跳过', async () => {
    const { db, calls } = fakeDb(2);
    const out = await refreshDerived(db, [
      { type: 'mn.commitment', id: 'c1' },
      { type: 'mn.commitment', id: 'c2' },
      { type: 'mn.commitment', id: 'c1' },
      { type: 'mn.decision', id: 'd1' },
      { type: 'mn.meeting', id: 'm1' },
      { type: 'content.entity', id: 'e1' },
    ]);
    expect(calls).toHaveLength(2);
    const c = calls.find((x) => /UPDATE mn_commitments/.test(x.sql))!;
    expect(c.params[0]).toEqual(['c1', 'c2']);
    expect(out).toEqual({ 'mn.commitment': 2, 'mn.decision': 2 });
  });

  it('空列表不发 SQL', async () => {
    const { db, calls } = fakeDb();
    expect(await refreshDerived(db, [])).toEqual({});
    expect(calls).toHaveLength(0);
  });

  it('每类 SQL 只读 active 边、只写 active 节点，并写对应缓存列', async () => {
    const { db, calls } = fakeDb();
    await refreshDerived(db, Object.keys(DERIVED_RULES).map((type, i) => ({ type, id: `n${i}` })));
    const by = (t: string) => calls.find((x) => new RegExp(`UPDATE ${t}\\b`).test(x.sql))!.sql;
    const cols: Record<string, string[]> = {
      mn_commitments: ['state', 'progress', 'due_at'],
      mn_decisions: ['is_current', 'superseded_by_id', 'based_on_ids'],
      mn_assumptions: ['verification_state'],
      mn_open_questions: ['status', 'times_raised', 'last_raised_meeting_id', 'raised_meeting_ids'],
      mn_risks: ['mention_count', 'heat_score', 'trend', 'mentioned_meeting_ids'],
      mn_judgments: ['reuse_count', 'linked_meeting_ids'],
    };
    for (const [t, cs] of Object.entries(cols)) {
      const s = by(t);
      expect(s).toMatch(/r\.status = 'active'/);
      expect(s).toMatch(/node_status = 'active'/);
      for (const c of cs) expect(s).toContain(c);
    }
    // staged 行没有边时回到基线；其他来源没有边时不动（兼容旧数据）
    expect(by('mn_commitments')).toMatch(/source = 'staged'/);
  });
});

describe('affectedNodesFromRelations', () => {
  it('取边的两端，去重', () => {
    expect(affectedNodesFromRelations([
      { src_type: 'mn.meeting', src_id: 'm1', dst_type: 'mn.commitment', dst_id: 'c1' },
      { srcType: 'mn.decision', srcId: 'd2', dstType: 'mn.decision', dstId: 'd1' },
      { src_type: 'mn.meeting', src_id: 'm1', dst_type: 'mn.commitment', dst_id: 'c1' },
    ])).toEqual([
      { type: 'mn.meeting', id: 'm1' },
      { type: 'mn.commitment', id: 'c1' },
      { type: 'mn.decision', id: 'd2' },
      { type: 'mn.decision', id: 'd1' },
    ]);
  });
});

describe('refreshWorkspace', () => {
  it('收集 workspace 内有 L2 边的节点 + staged 节点后刷新', async () => {
    const query = vi.fn(async (sql: string) => {
      if (/FROM mn_relations/.test(sql)) {
        return { rows: [{ type: 'mn.commitment', id: 'c1' }, { type: 'mn.decision', id: 'd1' }] };
      }
      if (/source = 'staged'/.test(sql) && /UNION ALL/.test(sql)) return { rows: [{ type: 'mn.commitment', id: 'c9' }] };
      return { rows: [], rowCount: 1 };
    });
    const out = await refreshWorkspace({ query } as any, 'ws-1');
    const upd = query.mock.calls.find((c: any) => /UPDATE mn_commitments/.test(c[0]))!;
    expect((upd as any)[1][0]).toEqual(['c1', 'c9']);
    expect(out.nodes).toBe(3);
  });
});
