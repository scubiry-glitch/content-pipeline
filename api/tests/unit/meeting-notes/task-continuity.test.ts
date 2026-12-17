import { expect, it } from 'vitest';
import { taskContinuity } from '../../../src/modules/meeting-notes/scope/taskContinuity.js';
import type {
  BusinessMeeting,
  BusinessScope,
} from '../../../src/modules/meeting-notes/scope/businessScope.js';
const project: BusinessScope = {
  id: 'p',
  kind: 'project',
  name: '南港计划',
  aliases: ['港区改造'],
  status: 'active',
};
const second = { ...project, id: 'q', name: '机场规划', aliases: [] };
const firm: BusinessScope = { kind: 'client', id: 'c', name: '蓝天', status: 'active' };
const corp = { ...firm, id: 'b', name: '蓝天物流' };
const scopes = [project, second, firm, corp];
const row = (id: string, when: string): BusinessMeeting => ({
  id,
  when,
  goals: ['完成港区改造货运码头验收'],
  title: '港区改造例会',
  text: id + ' 港区改造货运码头验收',
  links: new Set(),
  nodes: [
    { key: 'd' + id, kind: 'mn.decision', text: '港区改造码头验收' },
    { key: 'c' + id, kind: 'mn.commitment', text: '整理码头验收资料', actor: 'u' },
  ],
});
const a = row('a', '01'),
  b = row('b', '02'),
  t = row('t', '04');
const raw = {
  ...t,
  title: '施工进度',
  text: '码头验收资料完成',
  goals: ['货运码头验收'],
  nodes: [t.nodes[1]],
};
const history = [a, b].map((m) => ({ meetingId: m.id, scopeId: 'p', boundAt: '03' }));
const run = (
  docs: BusinessMeeting[],
  bindings = history,
  deny = new Set<string>(),
  rank = 'p',
  catalog = scopes,
) =>
  taskContinuity(docs, catalog, bindings, deny, () => ({ scopeId: rank, action: 'bind' })).choices.filter(
    (c) => c.meeting === 't',
  );
it('无项目名的续会需要两次独立的较早绑定、相同执行人、任务与目标', () => {
  expect(run([t, a, b].map((m) => (m.id === 't' ? raw : m)))).toEqual([
    expect.objectContaining({ scope: 'p', sources: ['a', 'b'] }),
  ]);
  for (const next of [
    { ...raw, goals: ['车辆运输'] },
    { ...raw, nodes: [{ ...raw.nodes[0], actor: 'v' }] },
    { ...raw, nodes: [{ ...raw.nodes[0], text: '其他项目交付' }] },
  ])
    expect(run([a, b, next])).toEqual([]);
});
it('排除同正文、同一时刻和未来的会议或绑定、人工否决与语义竞争', () => {
  for (const copy of [
    { ...a, text: b.text },
    { ...a, when: '04' },
    { ...a, when: '06' },
    { ...a, text: raw.text },
  ])
    expect(run([copy, b, raw])).toEqual([]);
  expect(run([a, b, raw], [history[0], { ...history[1], boundAt: '04' }])).toEqual([]);
  for (const key of ['t:p', 'a:p']) expect(run([a, b, raw], history, new Set([key]))).toEqual([]);
  expect(run([a, b, raw], history, new Set(), 'q')).toEqual([]);
  expect(run([a, b, raw], [...history, { ...history[0], scopeId: 'q' }])).toEqual([]);
});
it('无历史标签可从同一业务目标及标题中的唯一项目别名校验本场决策', () => {
  expect(run([t], []).map((r) => r.scope)).toEqual(['p']);
  for (const next of [
    { ...t, title: '港区改造与机场规划' },
    { ...t, text: '不涉及港区改造' },
    { ...t, nodes: [] },
  ])
    expect(run([next], [])).toEqual([]);
  expect(run([t], [], new Set(), 'p', [...scopes, { ...second, aliases: project.aliases }])).toEqual([]);
});
const company = {
  ...t,
  title: '蓝天物流对接',
  text: '蓝天物流负责货运码头验收',
  goals: [],
  nodes: [
    { key: 'd', kind: 'mn.decision', text: '蓝天物流负责验收' },
    { key: 'c', kind: 'mn.commitment', text: '蓝天物流交付清单' },
  ],
};
it('长名称里面的简称没有独立证据，不得重复认定为另一家公司', () => {
  const r = taskContinuity([company], scopes, [], new Set(), () => undefined);
  expect(r.choices.map((t) => t.scope)).toEqual(['b']);
  expect(r.nested.has('t:c')).toBe(true);
  const both = { ...company, text: company.text + '。另有蓝天负责测试' };
  expect(taskContinuity([both], scopes, [], new Set(), () => undefined).nested.has('t:c')).toBe(false);
});
it('公司仅在标题和一次决策里出现时须有独立履约佐证', () => {
  const single = { ...company, nodes: [company.nodes[0]] };
  expect(run([single], [])).toEqual([]);
  const earlier = { ...company, id: 'before', when: '01', text: '本月' + company.text };
  expect(run([earlier, single], []).map((t) => t.scope)).toEqual(['b']);
  expect(run([{ ...earlier, text: company.text }, single], [])).toEqual([]);
});
it('不把新的归属当作可传播的历史标签', () => {
  const next = { ...raw, id: 't', when: '06' };
  expect(run([a, b, next], [])).toEqual([]);
});
it('同一责任人在另一项目也承担相同事项，不能凭语义首选覆盖冲突', () => {
  const conflicting = { ...raw, id: 'c', when: '03', text: '另一次码头验收' };
  expect(
    run([a, b, conflicting, raw], [...history, { meetingId: 'c', scopeId: 'q', boundAt: '03' }]),
  ).toEqual([]);
});
it('缺少可区分的正式名称时，不能仅凭另一个项目的同名别名补标', () => {
  const ambiguous = { ...second, aliases: ['港区改造'] };
  expect(run([a, b, t], [], new Set(), 'p', [project, ambiguous])).toEqual([]);
});
it('本场、未来及同正文不进入语义画像，结果不依赖输入顺序', () => {
  const check = (docs: BusinessMeeting[]) => {
    let votes: string[] = [];
    taskContinuity(docs, scopes, [], new Set(), (id, seeds) => {
      if (id === 't') votes = seeds.map((s) => s.meetingId);
      return undefined;
    });
    return votes;
  };
  const docs = [b, t, { ...a, id: 'later', when: '09' }, a, { ...a, id: 'copy', text: t.text }];
  expect(check(docs)).toEqual(['a', 'b']);
  expect(check([...docs].reverse())).toEqual(['a', 'b']);
});
it('两场支持必须指向本场同一份承诺，不能把不同人的任务相加', () => {
  const different = { ...b, nodes: [{ ...b.nodes[1], actor: 'v' }] };
  const mixed = { ...raw, nodes: [...raw.nodes, { ...raw.nodes[0], key: 'other', actor: 'v' }] };
  expect(run([a, different, mixed])).toEqual([]);
});
