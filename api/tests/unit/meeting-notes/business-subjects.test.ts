import { expect, it } from 'vitest';
import {
  businessPlan,
  type BusinessMeeting,
  type BusinessScope,
} from '../../../src/modules/meeting-notes/scope/businessScope.js';
const company: BusinessScope = {
  id: 'c',
  name: '青山公司',
  kind: 'client',
  status: 'active',
  entityId: 'co1',
};
const project: BusinessScope = { id: 'p', name: '南港计划', kind: 'project', status: 'active' };
const fact = {
  meetingId: 'm',
  id: 'f',
  subject: '青山公司',
  predicate: '承担',
  object: '装卸服务',
  quote: '装卸服务由青山公司承担',
  subjectEntityId: 'co1',
  confidence: 0.9,
};
const meeting: BusinessMeeting = {
  id: 'm',
  when: '01',
  title: '青山公司进度',
  text: '装卸服务由青山公司承担。',
  goals: [],
  nodes: [{ key: 'd', kind: 'mn.decision', text: '确定青山公司负责装卸' }],
  links: new Set(),
  subjectFacts: [fact],
};
const run = (m = meeting, ss = [company], deny = new Set<string>()) => businessPlan([m], ss, [], deny);
it('以主语、原文、议程标题和本场决策核对公司，保留事实引用', () => {
  expect(run()).toEqual([{ meeting: 'm', scope: 'c', reason: 'subject', factIds: ['f'] }]);
  expect(run({ ...meeting, title: '其他议程' })).toEqual([]);
  expect(run({ ...meeting, nodes: [] })).toEqual([]);
  expect(run({ ...meeting, text: '仅提及青山公司。' + meeting.text })).toEqual([]);
});
it('同名分组、身份冲突、人工排除均不能补标', () => {
  expect(run(meeting, [company, { ...company, id: 'other' }])).toEqual([]);
  expect(run(meeting, [company], new Set(['m:c']))).toEqual([]);
  expect(run(meeting, [{ ...company, status: 'blocked' }])).toEqual([]);
});
it.each([
  { meetingId: 'other' },
  { subject: '外部公司', object: '青山公司' },
  { subjectEntityId: 'co2' },
  { quote: '并不存在的原文证据' },
  { confidence: 0.2 },
  { predicate: '' },
  { object: '' },
])('拒绝缺少佐证的事实 %j', (diff) => {
  expect(run({ ...meeting, subjectFacts: [{ ...fact, ...diff }] })).toEqual([]);
});
it('项目事实需要与项目召回一致，竞争项目必须复核', () => {
  const m = {
    ...meeting,
    title: '南港计划',
    text: '南港计划启动码头改造',
    nodes: [{ key: 'p', kind: 'mn.decision', text: '南港计划安排码头改造' }],
    subjectFacts: [{ ...fact, subject: '南港计划', subjectEntityId: null, quote: '南港计划启动码头改造' }],
  };
  const check = (scopeId: string, extra: BusinessScope[] = []) =>
    businessPlan([m], [project, ...extra], [], new Set(), new Map([['m', { scopeId, action: 'review' }]]));
  expect(check('p')).toHaveLength(1);
  expect(check('other')).toHaveLength(0);
  expect(check('p', [{ ...project, id: 'p2', name: '南港' }])).toHaveLength(0);
});
it('引句即使确实存在，和主语及宾语均无关也不取用', () => {
  const quote = '下周一开全体大会';
  expect(run({ ...meeting, text: meeting.text + quote, subjectFacts: [{ ...fact, quote }] })).toEqual([]);
});
it('接受原文能核对的工作内容，不能跨会传递主语推断', () => {
  const quote = '装卸服务已经落实';
  const m = { ...meeting, text: '青山公司。' + quote, subjectFacts: [{ ...fact, quote }] };
  expect(run(m)).toHaveLength(1);
  const follow = { ...meeting, id: 'n', when: '02', links: new Set(['m']), subjectFacts: undefined };
  expect(businessPlan([m, follow], [company], [], new Set()).map((t) => t.meeting)).toEqual(['m']);
});
it('本场已确认别名指向不同实体时不能借分组名合并', () => {
  const m = {
    ...meeting,
    text: meeting.text + '青山物流提供装卸服务',
    subjectFacts: [
      fact,
      { ...fact, id: 'a', subject: '青山物流', quote: '青山物流提供装卸服务', subjectEntityId: 'other' },
    ],
  };
  expect(run(m, [{ ...company, aliases: ['青山物流'] }])).toEqual([]);
});
it('分开统计分组名称、别名和历史参照，不把猜中其他名称的会议算成命中', async () => {
  const { subjectReach } = await import('../../../scripts/knowledge/meeting-profiles.js');
  const docs = [
    meeting,
    { ...meeting, id: 'b', text: '北港二期' },
    { ...meeting, id: 'n', text: '另一个项目' },
  ];
  const catalog = [
    company,
    { ...project, aliases: ['北港二期'] },
    { ...project, id: 'x', name: '另一个项目', status: 'blocked' },
  ];
  const rows = subjectReach(
    docs,
    catalog,
    [
      { meetingId: 'm', scopeId: 'p' },
      { meetingId: 'b', scopeId: 'p' },
      { meetingId: 'n', scopeId: 'x' },
    ],
    new Set(),
  );
  expect(rows.any).toEqual({
    named: 1,
    includingAliases: 2,
    referenced: 2,
    referenceNamed: 0,
    referenceIncludingAliases: 1,
  });
  expect(rows.project.includingAliases).toBe(1);
  expect(rows.client.referenced).toBe(0);
  expect(subjectReach(docs, catalog, [], new Set(['b:p'])).project.includingAliases).toBe(0);
});
