/** 目标 2（第二步：写入路径）：从 6 张会议信号表加载故事线候选，受工作区开关控制。 */
import { describe, expect, it } from 'vitest';
import { SIGNAL_TYPES, signalTypesEnabled } from '../../../src/modules/content-library/storylines/signals.js';
import { loadRoutingInputs, previewRouting } from '../../../src/modules/content-library/storylines/routingInputs.js';
import type { ConfirmedRoute } from '../../../src/modules/content-library/storylines/ruleRouting.js';

type Row = Record<string, unknown>;
type Query = { sql: string; params: unknown[] };

/** 按语句特征应答的假库：路由配置、别名、工作区策略，以及各信号表的行。 */
function fakeDb(opts: { signals?: unknown; aliases?: Row[]; tables?: Record<string, Row[]> } = {}) {
  const queries: Query[] = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      if (sql.includes('FROM workspaces')) return { rows: [{ enabled: false, signals: opts.signals }] };
      if (sql.includes('FROM content_dashboard_config')) return { rows: [] };
      if (sql.includes('kernel_registry_aliases')) return { rows: opts.aliases ?? [] };
      if (sql.includes('FROM v_question_ledger') || sql.includes('content_document_candidates') || sql.includes("a.source_kind='discussion'"))
        return { rows: [] };
      const table = Object.keys(opts.tables ?? {}).find((t) => sql.includes(`FROM ${t} x`));
      if (table) return { rows: opts.tables![table] };
      if (/FROM mn_\w+ x/.test(sql)) return { rows: [] };
      throw new Error('unexpected query: ' + sql.slice(0, 80));
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  return { db, queries };
}

const decisionRow = {
  id: 'd1', t1: '通过保租房定价方案', t2: '按南京口径执行', meeting: '保租房周会', at: '2026-02-01T00:00:00.000Z',
  pinned: true, scope_ids: ['s2', 's1'], scopes: ['南京城市更新', '保租房'],
};
const aliases = [{ id:'s1', alias: '保租房', name: '保租房' }];

describe('开关：contentLibraryQuality.storylineSignals', () => {
  it('未设置 = 不加载；true = 全部六类；对象 = 只开值为 true 的已知类型', () => {
    expect(signalTypesEnabled(undefined)).toEqual([]);
    expect(signalTypesEnabled(null)).toEqual([]);
    expect(signalTypesEnabled('yes')).toEqual([]);
    expect(signalTypesEnabled(true)).toEqual([...SIGNAL_TYPES]);
    expect(signalTypesEnabled({ decision: true, commitment: true, risk: true, assumption: false })).toEqual(['decision', 'commitment']);
  });
});

describe('写入路径：信号候选加载', () => {
  it('开关关闭时不碰任何信号表，候选里没有会议信号', async () => {
    const { db, queries } = fakeDb({ signals: undefined });
    const { candidates } = await loadRoutingInputs(db, 'ws', null, ['meeting_signal']);
    expect(candidates).toEqual([]);
    expect(queries.some((q) => /FROM mn_(decisions|assumptions|tensions|judgments|commitments|counterfactuals) x/.test(q.sql))).toBe(false);
  });

  it('按开关的类型逐表查询；决议表只取 active 且仍有效的行，经会议做工作区隔离', async () => {
    const { db, queries } = fakeDb({ signals: { decision: true }, tables: { mn_decisions: [] } });
    const { candidates } = await loadRoutingInputs(db, 'ws', null, ['meeting_signal']);
    expect(candidates).toEqual([]);
    const signalQueries = queries.filter((q) => q.sql.includes('FROM mn_'));
    expect(signalQueries).toHaveLength(1);
    const sql = signalQueries[0].sql;
    expect(sql).toContain('FROM mn_decisions x');
    expect(sql).toContain('JOIN v_mn_meeting m ON m.workspace_id=$1');
    expect(sql).toContain("x.node_status='active'");
    expect(sql).toContain('x.is_current IS NOT FALSE');
    expect(sql).toContain("s.kind IN ('project','client')");
    expect(signalQueries[0].params).toEqual(['ws', null]);
  });

  it('全部打开时查六张表；张力表没有 node_status，判断表用 abstracted_from_meeting_id', async () => {
    const { db, queries } = fakeDb({ signals: true });
    await loadRoutingInputs(db, 'ws', null, ['meeting_signal']);
    const tables = queries.filter((q) => q.sql.includes('FROM mn_')).map((q) => /FROM (mn_\w+) x/.exec(q.sql)![1]).sort();
    expect(tables).toEqual([...SIGNAL_TYPES].map((t) => `mn_${t}s`).sort());
    const tension = queries.find((q) => q.sql.includes('FROM mn_tensions x'))!;
    expect(tension.sql).not.toContain('node_status');
    const judgment = queries.find((q) => q.sql.includes('FROM mn_judgments x'))!;
    expect(judgment.sql).toContain('x.abstracted_from_meeting_id::text');
  });

  it('映射为候选：子类型、标题/摘要、会议日期、置顶、分组（自身 ∪ 会议），主体靠名称匹配正文与会议名', async () => {
    const { db } = fakeDb({ signals: { decision: true }, aliases, tables: { mn_decisions: [decisionRow] } });
    const { candidates } = await loadRoutingInputs(db, 'ws', null, ['meeting_signal']);
    expect(candidates).toEqual([{
      kind: 'meeting_signal', signalType: 'decision', id: 'd1',
      title: '通过保租房定价方案', summary: '按南京口径执行', at: '2026-02-01T00:00:00.000Z', pinned: true,
      subjects: ['保租房'], scopeIds: ['s2', 's1'], routeHints:[],
      identity:{conflicts:0,refs:[{id:'s1',name:'保租房',workspaceId:'ws',kind:'subject',
        origin:'registry',resolution:'confirmed',evidenceRefs:['registry:s1']}]},

    }]);
  });

  it('没有会议日期的信号不进候选；标题为空时用下一列正文', async () => {
    const { db } = fakeDb({
      signals: { commitment: true, counterfactual: true },
      tables: {
        mn_commitments: [{ id: 'c1', t1: '周五前给出口径', meeting: '周会', at: null, pinned: false, scope_ids: [], scopes: [] }],
        mn_counterfactuals: [{ id: 'f1', t1: '', t2: '若按整租推进', meeting: '周会', at: '2026-03-01T00:00:00.000Z', pinned: false, scope_ids: [], scopes: [] }],
      },
    });
    const { candidates } = await loadRoutingInputs(db, 'ws', null, ['meeting_signal']);
    expect(candidates.map((c) => (c as { id: string }).id)).toEqual(['f1']);
    expect(candidates[0]).toMatchObject({ signalType: 'counterfactual', title: '若按整租推进', summary: '' });
  });

  it('指定分组重算时，只取自身属于该分组或会议挂在该分组下的信号', async () => {
    const { db, queries } = fakeDb({ signals: { decision: true }, tables: { mn_decisions: [] } });
    await loadRoutingInputs(db, 'ws', '11111111-1111-1111-1111-111111111111', ['meeting_signal']);
    const sql = queries.find((q) => q.sql.includes('FROM mn_decisions x'))!;
    expect(sql.params).toEqual(['ws', '11111111-1111-1111-1111-111111111111']);
    expect(sql.sql).toContain('$2::uuid');
    expect(sql.sql).toContain('x.scope_id=$2::uuid');
    expect(sql.sql).toContain('mn_scope_members');
  });
});

describe('预演摘要按信号类型拆分', () => {
  const rules: ConfirmedRoute[] = [{
    id: 'r1', subjectId: 'sub1', topicId: 't1', label: '保租房', priority: 1, goal: '', dimension: '',
    subjectsAny: ['保租房'], matchAny: ['保租房'], excludeAny: [], backbone: false, backboneMatchAny: [], reserved: false, signal: '',
  }];
  const signal = (signalType: string, id: string, subjects: string[]) => ({
    kind: 'meeting_signal' as const, signalType: signalType as 'decision', id, title: `${subjects.join(' ')} ${id}`, subjects, at: '2026-02-01', scopeIds: [] as string[],
  });

  it('每种信号类型各有 examined / withSubject / matched', () => {
    const candidates = [
      signal('decision', 'd1', ['保租房']),
      signal('decision', 'd2', []),
      signal('commitment', 'c1', ['保租房']),
      signal('judgment', 'j1', ['别的主体']),
    ];
    const summary = previewRouting(rules, candidates);
    expect(summary.examined).toBe(4);
    expect(summary.matched).toBe(2);
    expect(summary.bySignalType).toEqual({
      decision: { examined: 2, withSubject: 1, matched: 1 },
      commitment: { examined: 1, withSubject: 1, matched: 1 },
      judgment: { examined: 1, withSubject: 1, matched: 0 },
    });
  });
});
