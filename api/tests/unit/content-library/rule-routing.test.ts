import { expect, it } from 'vitest';
import { planSubjectRoutes, type RoutingCandidate, type ConfirmedRoute } from '../../../src/modules/content-library/storylines/ruleRouting.js';

const rule: ConfirmedRoute = {
  id: 'growth', subjectId: 'subject-a', topicId: 'topic-1', label: '客户增长', priority: 90,
  subjectsAny: ['银行'], matchAny: ['客群\\s*增长'], signal: 'high',
};
const doc: RoutingCandidate = { kind: 'document', id: 'same', subjects: ['银行'], title: '客群 增长', at: '2026-11-01' };
const question: RoutingCandidate = { ...doc, kind: 'meeting_question', title: '细分客群增长' };
const discussion: RoutingCandidate = { ...doc, kind: 'discussion', title: '季度总结：客群增长' };
const routes: ConfirmedRoute[] = [
  rule, { ...rule, id: 'high-2', priority: 80, topicId: 'topic-2' },
  { ...rule, id: 'secondary', priority: 70, topicId: 'topic-3', signal: 'low', subjectId: 'subject-b', excludeAny: ['季度'] },
  { ...rule, id: 'backbone', priority: 100, topicId: 'topic-4', backbone: true, backboneMatchAny: ['季度总结'] },
  { ...rule, id: 'reserved', priority: 120, topicId: 'topic-5', reserved: true },
];
const nodes = [doc, question, discussion];

it('取最高优先级主线，仅允许显式副线与关键节点总线，跨类型同 ID 的证据分别保留', () => {
  const result = planSubjectRoutes(routes, [...nodes, { ...doc, id: 'other', subjects: ['其他'] }]);
  const lines = result.changed.flatMap(subject => subject.lines);
  const members = (id: string) => lines.find(line => line.route.id === id)?.nodes.map(node => node.kind).sort();
  expect(members('growth')).toEqual(['discussion', 'document', 'meeting_question']);
  expect(members('high-2')).toBeUndefined();
  expect(members('secondary')).toEqual(['document', 'meeting_question']);
  expect(members('backbone')).toEqual(['discussion']);
  expect(members('reserved')).toBeUndefined();
  expect(lines.flatMap(line => line.nodes).every(node => node.id === 'same')).toBe(true);
});

it('乱序与重放结果相同，仅相关主体失效：其他主体更新、规则优先级变化和别名解析后重跑', () => {
  const otherRule = { ...rule, id: 'other', subjectId: 'subject-c', topicId: 'topic-c', subjectsAny: ['独立公司'] };
  const allRules = [...routes, otherRule];
  const isolated: RoutingCandidate = { ...doc, id: 'independent', subjects: ['独立公司'] };
  const initial = planSubjectRoutes(allRules, [...nodes, isolated]);
  expect(planSubjectRoutes([...allRules].reverse(), [isolated, ...nodes].reverse())).toEqual(initial);
  const previous = new Map(initial.changed.map(subject => [subject.subjectId, subject.hash]));
  expect(planSubjectRoutes(allRules, [...nodes, isolated], previous).changed).toEqual([]);
  const revised = [...nodes, { ...isolated, title: '客户全生命周期' }];
  const delta = planSubjectRoutes(allRules, revised, previous);
  expect(delta.changed.map(subject => subject.subjectId)).toEqual(['subject-c']);
  const incremental = initial.changed.map(subject => delta.changed.find(s => s.subjectId === subject.subjectId) ?? subject);
  expect(incremental).toEqual(planSubjectRoutes(allRules, revised).changed);
  const promotion = allRules.map(r => r.id === 'secondary' ? { ...r, priority: 110 } : r);
  expect(planSubjectRoutes(promotion, revised, previous).changed.map(s => s.subjectId)).toEqual(['subject-a', 'subject-b', 'subject-c']);
});

it('主体沿用已确认名称与别名，显式主体与标题扫描取并集，歧义别名留待复核', async () => {
  const { routingSubjects } = await import('../../../src/modules/content-library/storylines/routingInputs.js');
  const resolver = routingSubjects(['银行', '贝壳'], [['银行集团', '银行'], ['集团', '银行'], ['集团', '贝壳']]);
  expect(resolver(['银行集团'], '贝壳季度目标')).toEqual(['贝壳', '银行']);
  expect(resolver([], '关于贝壳阶段目标')).toEqual(['贝壳']);
  expect(resolver(['集团'], '集团目标')).toEqual([]);
  expect(resolver(['未知'], '银行季度目标')).toEqual(['银行']);
  expect(resolver(['未知'], '关于贝壳阶段目标')).toEqual(['贝壳']);
});

it('重算同一条线保留人工命名、固定成员和撤出的历史引用，证据事件只携带来源标识', async () => {
  const { routeLineInput } = await import('../../../src/modules/content-library/storylines/ruleRouting.js');
  const { mergeStoryline } = await import('../../../src/modules/content-library/storylines/engine.js');
  const firstInput = routeLineInput({ route: rule, nodes: [doc, question] });
  const stored = mergeStoryline(null, firstInput);
  stored.labelSource = 'manual';
  stored.label = '编辑定名';
  stored.members[0].pinned = true;
  stored.members[0].event = { manual: true };
  const newer = routeLineInput({ route: { ...rule, label: '目录改名' }, nodes: [discussion] });
  expect(newer.identityKey).toBe(firstInput.identityKey);
  const rebuilt = mergeStoryline(stored, newer);
  expect(rebuilt.label).toBe('编辑定名');
  expect(rebuilt.members).toHaveLength(3);
  expect(rebuilt.members.find(m => m.pinned)?.event).toEqual({ manual: true });
  expect(rebuilt.members.find(m => m.sourceKind === 'discussion')?.event).toEqual({
    routeId: rule.id, signal: rule.signal, sourceKind: 'discussion', sourceId: discussion.id,
  });
});

it('项目冲突不能通过主体匹配进入自动路由', () => {
  const result = planSubjectRoutes(routes, [{ ...question, projectConflict: true }]);
  expect(result.changed.flatMap(s => s.lines)).toEqual([]);
});
