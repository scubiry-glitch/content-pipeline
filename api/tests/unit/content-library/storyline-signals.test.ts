/** 目标 2（第一步：读路径与契约）：故事线成员认识「会议信号」meeting_signal。 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SIGNAL_SOURCE, SIGNAL_SUMMARY, SIGNAL_TYPES, isSignalType } from '../../../src/modules/content-library/storylines/signals.js';
import { planSubjectRoutes, routeLineInput, type ConfirmedRoute } from '../../../src/modules/content-library/storylines/ruleRouting.js';
import { memberScopeIndex } from '../../../src/modules/content-library/views/memberScopes.js';
import { narrateSteps } from '../../../src/modules/content-library/views/storylineStages.js';
import { prepareStorylineSummary } from '../../../src/modules/content-library/views/storylineSummary.js';
import { sourceIdLists } from '../../../src/modules/content-library/views/projection.js';
import { nodeEvidence } from '../../../src/modules/content-library/views/nodeEvidence.js';
import { loadCausalEvidence } from '../../../src/modules/content-library/storylines/causalEvidence.js';

const route: ConfirmedRoute = {
  id: 'r1', subjectId: 's1', topicId: 't1', label: '保租房进展', priority: 90,
  subjectsAny: ['保租房'], matchAny: ['保租房'], signal: 'high',
};
const signal = (signalType: string, over: Record<string, unknown> = {}) => ({
  kind: 'meeting_signal', id: 'sig-1', signalType, title: '保租房租金定价方案通过', at: '2026-02-01T00:00:00.000Z',
  subjects: ['保租房'], scopeIds: [], ...over,
});

describe('会议信号注册表', () => {
  it('第一梯队六类信号；风险是 scope 级聚合、没有会议与日期，不作为带日期的成员', () => {
    expect([...SIGNAL_TYPES]).toEqual(['decision', 'assumption', 'tension', 'judgment', 'commitment', 'counterfactual']);
    expect(isSignalType('risk')).toBe(false);
    expect(isSignalType('commitment')).toBe(true);
  });

  it('每类信号都标明来源表、会议列与正文列（可复用判断的会议列不是 meeting_id）', () => {
    expect(SIGNAL_SOURCE.judgment.meeting).toBe('abstracted_from_meeting_id');
    expect(SIGNAL_SOURCE.decision.table).toBe('mn_decisions');
    expect(SIGNAL_SOURCE.counterfactual.text).toEqual(['rejected_path', 'tracking_note']);
    for (const type of SIGNAL_TYPES) expect(SIGNAL_SOURCE[type].text.length).toBeGreaterThan(0);
  });

  it('每类信号在摘要里有固定分节与标签', () => {
    expect(SIGNAL_SUMMARY.commitment).toEqual({ section: 'checks', label: '会议承诺' });
    expect(SIGNAL_SUMMARY.decision.section).toBe('conclusions');
  });
});

describe('归线与成员', () => {
  it('路由线里的信号成员是证据角色，事件里带 signalType', () => {
    const input = routeLineInput({ route, nodes: [signal('commitment')] });
    const member = input.extraMembers![0];
    expect(member).toMatchObject({ sourceKind: 'meeting_signal', sourceId: 'sig-1', role: 'evidence' });
    expect(member.event).toMatchObject({ routeId: 'r1', signalType: 'commitment', title: '保租房租金定价方案通过' });
    expect(input.lastActiveAt).toBe('2026-02-01T00:00:00.000Z');
  });

  it('信号走同一条路由规则，并计入主体指纹：类型变了会触发重算', () => {
    const a = planSubjectRoutes([route], [signal('decision')]).changed[0];
    const b = planSubjectRoutes([route], [signal('assumption')]).changed[0];
    expect(a.lines[0].nodes.map((n) => n.id)).toEqual(['sig-1']);
    expect(a.hash).not.toBe(b.hash);
    expect(planSubjectRoutes([route], [signal('decision')], new Map([['s1', a.hash]])).skipped).toEqual(['s1']);
  });
});

describe('泳道分组', () => {
  const scopes = [
    { id: 'p1', name: '保租房', kind: 'project' },
    { id: 't1', name: '装修信托', kind: 'topic' },
  ];
  it('会议信号用候选上算好的 scopeIds，只认项目 / 相关方', () => {
    const index = memberScopeIndex([{ kind: 'meeting_signal', id: 'sig-1', scopeIds: ['t1', 'p1'] }], { scopes });
    expect(index.get(JSON.stringify(['meeting_signal', 'sig-1']))).toEqual({
      scopeIds: ['p1'], scopeNames: ['保租房'], scopeKinds: ['project'],
    });
  });
  it('信号不会被当成资产去查分组', () => {
    const index = memberScopeIndex(
      [{ kind: 'meeting_signal', id: 'sig-1' }, { kind: 'document', id: 'd1' }],
      { assets: [{ id: 'sig-1', scope_id: 'p1' }, { id: 'd1', scope_id: 'p1' }], scopes },
    );
    expect(index.has(JSON.stringify(['meeting_signal', 'sig-1']))).toBe(false);
    expect(index.get(JSON.stringify(['document', 'd1']))!.scopeNames).toEqual(['保租房']);
  });
});

describe('阶段叙事与摘要', () => {
  it('阶段构成按信号类型命名', () => {
    const [step] = narrateSteps([{ at: '2026-02-01T00:00:00.000Z', eventIds: ['e1', 'e2'] }], 0, (key) =>
      key === 'e1'
        ? { kind: 'meeting_signal', signalType: 'decision', title: '保租房租金定价方案通过' }
        : { kind: 'meeting_question', title: '谁来定价' },
    );
    expect(step.summary).toContain('1 项决议');
    expect(step.summary).toContain('1 个提问');
  });

  it('摘要把信号放进对应分节，且不把信号 id 当成资产去查', async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db = {
      query: async (sql: string, params: unknown[] = []) => {
        queries.push({ sql, params });
        return { rows: sql.includes('to_regclass') ? [{ ready: false }] : [] };
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    const node = {
      id: 'sig-1', kind: 'meeting_signal', signalType: 'commitment', title: '周五前给出定价口径', at: '2026-02-01',
      subjects: [], signalTier: null, pinned: false, facets: [], parties: [], groupId: null, confidentiality: null,
      lineKeys: ['route:x'], reviewReason: null, scopeIds: [],
    };
    const p = { lines: [], nodes: [node], nodeByKey: new Map([[JSON.stringify(['meeting_signal', 'sig-1']), node]]), routeGoals: new Map(), meta: () => ({}) };
    const line = { members: [{ kind: 'meeting_signal', id: 'sig-1', origins: ['route:x'], memberIds: [] }] };
    const result = await prepareStorylineSummary(db, 'ws', null, undefined, p as never, line as never);
    expect(result.sections.checks).toEqual([
      expect.objectContaining({ text: '周五前给出定价口径', label: '会议承诺', source: { id: 'sig-1', kind: 'meeting_signal', title: '周五前给出定价口径' } }),
    ]);
    expect(queries.some((q) => q.params.flat().includes('sig-1'))).toBe(false);
  });
});

describe('读路径按类型分流', () => {
  it('投影只把文档/讨论的 id 送去查资产，问题查账本，信号不查资产', () => {
    const lists = sourceIdLists([
      { kind: 'document', id: 'd1' }, { kind: 'discussion', id: 'c1' },
      { kind: 'meeting_question', id: 'q1' }, { kind: 'meeting_signal', id: 'sig-1' },
    ]);
    expect(lists.assets).toEqual(['d1', 'c1']);
    expect(lists.questions).toEqual(['q1']);
    expect(lists.assets).not.toContain('sig-1');
  });

  it('节点证据按信号类型查来源表，并经会议做工作区隔离', async () => {
    const queries: string[] = [];
    const db = {
      query: async (sql: string) => {
        queries.push(sql);
        return { rows: [{ meetingId: 'm1', meetingTitle: '周会', text: '通过定价方案', raw: { confidence: 0.9 } }] };
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    const node = { id: 'sig-1', kind: 'meeting_signal', signalType: 'decision', lineKeys: [], groupId: null };
    const p = { lines: [], meta: () => ({}) };
    const result = await nodeEvidence(db, 'ws', p as never, node as never);
    expect(result.data.summary).toBe('通过定价方案');
    expect(result.data.upstream).toEqual([{ id: 'm1', label: '周会' }]);
    expect(queries[0]).toContain('FROM mn_decisions');
    expect(queries[0]).toContain('v_mn_meeting');
    expect(queries[0]).toContain("node_status='active'");
  });

  it('因果证据的标题来源认识会议信号', async () => {
    let sql = '';
    const db = {
      query: async (s: string) => {
        sql = s;
        return { rows: [] };
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    await loadCausalEvidence(db, 'ws', ['11111111-1111-1111-1111-111111111111']);
    expect(sql).toContain("WHEN 'meeting_signal'");
  });
});

describe('迁移与启动清单', () => {
  it('迁移放开四处成员类型约束，且已登记到启动清单', () => {
    const sql = readFileSync(resolve(import.meta.dirname, '../../../src/modules/content-library/migrations/034-storyline-signals.sql'), 'utf8');
    for (const table of ['content_storyline_members', 'content_storyline_member_decisions', 'content_storyline_membership', 'content_storyline_reorg_events']) {
      expect(sql, table).toContain(table);
    }
    expect(sql.match(/meeting_signal/g)!.length).toBeGreaterThanOrEqual(4);
    expect(sql).toContain('pg_get_constraintdef');
    const boot = readFileSync(resolve(import.meta.dirname, '../../../src/db/ensureKnowledgeSchema.ts'), 'utf8');
    expect(boot).toContain("'034-storyline-signals.sql'");
  });
});
