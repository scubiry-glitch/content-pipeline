import { expect, it } from 'vitest';
import {
  businessPlan,
  type BusinessMeeting,
} from '../../../src/modules/meeting-notes/scope/businessScope.js';
const project = { id: 'p', name: '北岛航运', kind: 'project' as const, status: 'active' };
const client = { id: 'c', name: '青山公司', kind: 'client' as const, status: 'active' };
const a: BusinessMeeting = {
  id: 'a',
  when: '01',
  text: '北岛航运安排青山公司负责南港货轮维修。青山公司将更新南港修船报价。',
  title: '北岛航运周会',
  goals: ['青山公司负责南港货轮维修'],
  links: new Set(),
  nodes: [
    { key: 'd', kind: 'mn.decision', text: '北岛航运委托青山公司维修南港货轮' },
    { key: 'c', kind: 'mn.commitment', text: '报送南港修船报价', actor: 'u', decision: 'd' },
  ],
};
const b: BusinessMeeting = {
  id: 'b',
  when: '03',
  text: '南港货轮维修完成，更新报价。',
  title: '进度',
  goals: ['南港货轮维修'],
  links: new Set(['a']),
  nodes: [{ key: 'd2', kind: 'mn.commitment', text: '报送南港修船报价', actor: 'u' }],
};
const tags = (ms: BusinessMeeting[], scopes = [project, client]) =>
  businessPlan(ms, scopes, [], new Set())
    .map((x) => [x.meeting, x.scope])
    .sort();
it('使用决策与执行人的关联，按事实延续到下一场，不依赖历史标签', () => {
  expect(tags([b, a])).toEqual([
    ['a', 'c'],
    ['a', 'p'],
    ['b', 'c'],
    ['b', 'p'],
  ]);
});
it('提及、摘要或同一责任人都不能单独决定归属', () => {
  expect(tags([{ ...a, nodes: [] }])).toEqual([]);
  expect(tags([{ ...a, text: '仅提及北岛航运和青山公司' }])).toEqual([]);
  expect(tags([a, { ...b, links: new Set() }]).some((t) => t[0] === 'b')).toBe(false);
  expect(
    tags([a, { ...b, nodes: [{ ...b.nodes[0], text: '调整机房温度' }], goals: [] }]).some(
      (t) => t[0] === 'b',
    ),
  ).toBe(false);
});
it('未来、重复正文、驳回证据和同名冲突都不能沿关系传播', () => {
  for (const row of [
    { ...a, when: '04' },
    { ...a, text: b.text },
  ])
    expect(tags([row, b]).some((t) => t[0] === 'b')).toBe(false);
  expect(tags([a], [project, { ...project, id: 'dup' }])).toEqual([]);
  expect(businessPlan([a, b], [project], [], new Set(['a:p']))).toEqual([]);
  expect(businessPlan([a, b], [project], [], new Set(['b:p'])).map((t) => t.meeting)).toEqual(['a']);
});
it('两个项目各有执行证据，均转复核', () => {
  const other = { ...project, id: 'q', name: '西陆空运' };
  expect(
    tags(
      [
        {
          ...a,
          text: a.text + '西陆空运调整报价',
          title: '北岛航运与西陆空运',
          nodes: [...a.nodes, { key: 'other', kind: 'mn.commitment', text: '西陆空运调整报价', actor: 'x' }],
        },
      ],
      [project, other],
    ),
  ).toEqual([]);
});
it('同一机构在有责任人的承诺和决策中形成执行链，未进入摘要也保留', () => {
  const row = {
    ...a,
    title: '例会',
    goals: [],
    nodes: [a.nodes[0], { ...a.nodes[1], text: '报送青山公司的修船报价' }],
  };
  expect(tags([row], [client])).toEqual([['a', 'c']]);
  expect(tags([{ ...row, nodes: [row.nodes[1], row.nodes[1]] }], [client])).toEqual([]);
});
it('已绑定的历史项目与当场推断不一致时，禁止沿边传播错误项目', () => {
  const other = { ...project, id: 'q', name: '西陆空运' };
  const out = businessPlan(
    [a, b],
    [project, other],
    [{ meetingId: 'a', scopeId: 'q', boundAt: '02' }],
    new Set(),
  );
  expect(out.filter((t) => t.meeting === 'b')).toEqual([]);
});
it('仅关联到本场另一个人的承诺，不应传播合同甲方', () => {
  const multi = {
    ...a,
    nodes: [...a.nodes, { key: 'extra', kind: 'mn.commitment', actor: 'x', text: '核对员工福利' }],
  };
  const follow = { ...b, nodes: [{ ...b.nodes[0], actor: 'x' }] };
  expect(tags([multi, follow]).filter((t) => t[0] === 'b')).toEqual([]);
});
it('向量只召回，必须有执行事实印证；无候选或排名冲突则停在复核', () => {
  const run = (m: BusinessMeeting, key: string) =>
    businessPlan([m], [project], [], new Set(), new Map([[m.id, { scopeId: key, action: 'bind' }]]));
  expect(run(a, 'other')).toEqual([]);
  expect(run({ ...a, nodes: [] }, 'p')).toEqual([]);
  expect(run({ ...a, title: '例会' }, 'p')).toHaveLength(1);
  expect(businessPlan([a], [project], [], new Set(), new Map())).toEqual([]);
});
it('风险指向的机构需有原文和执行链支持，竞争或仅列为风险均不能补标', () => {
  const row = { ...a, title: '会议', goals: [], affected: ['青山公司'] };
  expect(tags([row], [client])).toHaveLength(1);
  expect(tags([{ ...row, nodes: [] }], [client])).toEqual([]);
  expect(tags([{ ...row, text: '另有其他机构' }], [client])).toEqual([]);
});
it('拒绝的候选不可用作历史佐证，同一正文的多份副本只计一次', () => {
  const m = { ...b, text: '青山公司跟进南港货轮维修', links: new Set<string>() };
  const p = { ...a, id: 'x' };
  const other = { ...p, text: a.text + '新一期' };
  expect(tags([a, p, m], [client]).some((t) => t[0] === 'b')).toBe(false);
  expect(tags([a, other, m], [client]).some((t) => t[0] === 'b')).toBe(true);
  expect(businessPlan([a, other, m], [client], [], new Set(['x:c'])).some((t) => t.meeting === 'b')).toBe(
    false,
  );
});
it('跨会边若指向的是另一项承诺，不把整场其他决策带过来', () => {
  const source = {
    ...a,
    nodes: [...a.nodes, { key: 'different', kind: 'mn.commitment', actor: 'u', text: '汇总油价' }],
  };
  const follow = { ...b, targets: new Set(['different']) };
  expect(tags([source, follow]).some((t) => t[0] === 'b')).toBe(false);
  expect(tags([source, { ...follow, targets: new Set(['d']) }]).some((t) => t[0] === 'b')).toBe(true);
});
it('英文缩写不能从完整单词中截取', () => {
  const row = {
    ...a,
    text: 'chair',
    title: 'chair',
    nodes: [{ key: 'c', kind: 'mn.commitment', actor: 'u', text: 'chair' }],
  };
  expect(tags([row], [{ ...client, name: 'AI' }])).toEqual([]);
});
it('回放强制只读，授权边界不一致时禁止读取会议', async () => {
  const { auditBusiness } = await import('../../../scripts/knowledge/meeting-business.js');
  const seen: string[] = [];
  const mock = (safe: boolean) =>
    ({
      query: async (sql: string) => {
        seen.push(sql);
        return { rows: [{ safe }], rowCount: 0 };
      },
    }) as unknown as import('pg').Client;
  await expect(auditBusiness(mock(false), 'w')).rejects.toThrow('read-only');
  await expect(auditBusiness(mock(true), 'w', 'x')).rejects.toThrow('owner');
  expect(seen.some((sql) => sql.includes('v_mn_meeting'))).toBe(false);
});
it('同一人连续履约且两次独立的目标和归属都一致，续会可省略全名', () => {
  const prior = { ...a, id: 'second', when: '02', text: a.text + '追加一期' };
  const follow = { ...b, links: new Set<string>() };
  const bindings = [a, prior].map((m) => ({ meetingId: m.id, scopeId: 'c', boundAt: m.when }));
  const plan = (ms: BusinessMeeting[], h = bindings) =>
    businessPlan(ms, [client], h, new Set()).filter((t) => t.meeting === 'b');
  expect(plan([a, prior, follow])).toHaveLength(1);
  expect(plan([a, prior, follow], [bindings[0], { ...bindings[1], boundAt: '04' }])).toEqual([]);
  expect(plan([a, prior, { ...follow, nodes: [{ ...b.nodes[0], actor: 'other' }] }])).toEqual([]);
  expect(
    plan([a, prior, { ...follow, nodes: [{ ...b.nodes[0], text: '排查税务风险' }], goals: ['团队招聘'] }]),
  ).toEqual([]);
});
