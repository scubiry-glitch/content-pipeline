import { it, expect, vi } from 'vitest';
import {
  type SubjectClaim,
  meetingFamilies,
  discoverScopes,
  readScopeDiscovery,
} from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import type {
  BusinessMeeting,
  BusinessScope,
} from '../../../src/modules/meeting-notes/scope/businessScope.js';
const name = '蓝天物流';
const make = (id: string): BusinessMeeting => ({
  id,
  when: id,
  title: '仓库验收',
  text: id + '蓝天物流负责仓库验收。',
  nodes: [
    { key: 'd' + id, kind: 'mn.decision', text: '委托蓝天物流验收仓库' },
    { key: 'j' + id, kind: 'mn.commitment', text: '蓝天物流提交仓库验收清单', actor: 'p' },
  ],
  links: new Set(),
  goals: ['安排仓库验收'],
});
const fact = {
  meetingId: '01',
  workspaceId: 'w',
  kind: 'client' as const,
  name,
  entityId: 'company',
  sourceId: 'fact',
};
const a = make('01'),
  b = make('02'),
  d = make('03');
function plan(
  ms = [a, b, d],
  claims: SubjectClaim[] = [fact],
  scopes: BusinessScope[] = [],
  reserved: string[] = [],
) {
  return discoverScopes('w', ms, claims, scopes, reserved);
}
it('按原文与同场映射合并证据，含传递、环和相同正文', () => {
  const rows = [a, b, d, { ...make('04'), text: b.text }, make('05')];
  const edges = new Map([
    ['01', '03'],
    ['02', '01'],
    ['03', '02'],
  ]);
  const groups = meetingFamilies(rows, edges);
  expect(new Set(groups.values()).size).toBe(2);
  expect(groups.get('01')).toEqual(groups.get('04'));
  expect(meetingFamilies([...rows].reverse(), edges)).toEqual(groups);
});
it('业务主体有两场履约证据后才首次建组，回标包括首场，来源 ID 可复核', () => {
  const p = plan();
  expect(p.arrival.map((x) => x.meeting)).toEqual(['02', '03']);
  expect(p.backfill.map((x) => x.meeting)).toEqual(['01', '02', '03']);
  expect(p.arrival[0]).toMatchObject({ kind: 'client', name, sourceId: 'fact', evidence: ['01', '02'] });
  expect(p.arrival[0].id).toBe(p.backfill[0].id);
  expect(plan([d, b, a])).toEqual(p);
});
it('将来才核实的机构不进入首次判断，当时没有执行证据的会议也不能回标', () => {
  const later = { ...fact, meetingId: '03' };
  expect(plan([a, b, d], [later]).arrival.map((x) => x.meeting)).toEqual(['03']);
  expect(plan([a, b, { ...d, nodes: [] }], [later]).backfill.map((x) => x.meeting)).toEqual(['01', '02']);
});
it('分段、同正文、无原文、只提及与单一观点均不足，入库同一时刻不能互证', () => {
  for (const x of [
    { ...b, nodes: [] },
    { ...b, text: a.text },
    { ...b, text: '其他单位' },
    { ...b, text: '例如蓝天物流负责仓库验收' },
    { ...b, nodes: [{ ...b.nodes[0], kind: 'mn.question' }] },
  ])
    expect(plan([a, x]).backfill).toEqual([]);
  expect(
    plan([
      { ...a, family: 'f' },
      { ...b, family: 'f' },
    ]).backfill,
  ).toEqual([]);
  expect(plan([a, { ...b, when: a.when }]).arrival).toEqual([]);
});
it('跨工作区、同名不同实体、同名不同类型、已合并或已有分组别名均不新建', () => {
  expect(plan([a, b], [{ ...fact, workspaceId: 'other' }]).backfill).toEqual([]);
  expect(plan([a, b], [fact, { ...fact, meetingId: '02', entityId: 'other' }]).backfill).toEqual([]);
  expect(plan([a, b], [fact, { ...fact, meetingId: '02', kind: 'project' }]).backfill).toEqual([]);
  expect(plan([a, b], [fact], [], [name]).backfill).toEqual([]);
  for (const label of [name, '蓝天', '蓝天物流集团'])
    expect(
      plan(
        [a, b],
        [fact],
        [{ kind: 'client', name: '已存在', aliases: [label], status: 'active', id: 'other' }],
      ).backfill,
    ).toEqual([]);
});
it('后来发生同名歧义，保留当时首次判断并在回标时停止自动归属', () => {
  const p = plan([a, b, d], [fact, { ...fact, meetingId: '03', entityId: 'other' }]);
  expect(p.arrival.map((t) => t.meeting)).toEqual(['02']);
  expect(p.backfill).toEqual([]);
});
it('新项目须有清晰目标，不能和已有项目或其他新项目竞争', () => {
  const rows = [a, b].map((t) => ({ ...t, title: name + '项目例会', goals: [name + '仓库验收'] }));
  const project = { ...fact, kind: 'project' as const };
  expect(discoverScopes('w', rows, [project], [], []).arrival).toHaveLength(1);
  expect(discoverScopes('w', [a, b], [project], [], []).arrival).toEqual([]);
  const other = { id: 'p', kind: 'project' as const, name: '仓库验收', status: 'active' };
  expect(discoverScopes('w', rows, [project], [other], []).arrival).toEqual([]);
});
it('读取抽取名时复核输入指纹和工作区，驳回及已合并名称同样保留给冲突检查', async () => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readScopeDiscovery(db, 'w', [a], []);
  expect(db.query.mock.calls[0][0]).toContain('x.fingerprint=md5');
  expect(db.query.mock.calls[0][0]).toContain('x.workspace_id=$1');
  expect(db.query.mock.calls[0][1]).toEqual(['w', ['01']]);
  expect(db.query.mock.calls[1][0]).toContain('workspace_id=$1');
  expect(db.query.mock.calls[1][0]).toContain('merged');
});
it('空目录回测只在评分时恢复已有分组，区分已知差异与无参照', async () => {
  const { scoreRediscovery } = await import('../../../scripts/knowledge/meeting-discovery.js');
  const p = plan();
  const scopes: BusinessScope[] = [
    { id: 'c', kind: 'client', status: 'active', name: '蓝天物流集团', aliases: [name] },
  ];
  const refs = [
    { meetingId: '01', scopeId: 'c', kind: 'client' },
    { meetingId: '02', scopeId: 'other', kind: 'client' },
  ];
  const score = scoreRediscovery(p.backfill, scopes, refs, new Set());
  expect(score).toEqual({ matched: 1, different: 1, noReference: 1, noGroup: 0, excluded: 0 });
  expect(scoreRediscovery(p.backfill, scopes, refs, new Set(['01:c'])).excluded).toBe(1);
  expect(scoreRediscovery(p.backfill, [], refs, new Set()).noGroup).toBe(3);
});
it('回放报告分开计算新分组、新关系和净增覆盖，已有项目不可被覆盖', async () => {
  const { businessReport } = await import('../../../scripts/knowledge/meeting-report.js');
  const scopes: BusinessScope[] = [{ id: 'p', kind: 'project', status: 'active', name: '原项目' }];
  const refs = [{ meetingId: '01', scopeId: 'p', kind: 'project', boundAt: '01' }];
  const report = businessReport([a, b, d], scopes, refs, [], new Map(), new Map(), () => []);
  const result = report(['01', '02', '03'], false, [{ meeting: '01', scope: 'p' }], undefined, [
    ...plan().backfill,
    { ...plan().backfill[0], id: 'q', name: '新项目', kind: 'project' },
  ]);
  expect(result.growth).toEqual({
    clientGroups: 1,
    clientLinks: 3,
    projectGroups: 0,
    projectLinks: 0,
    extraMeetings: 2,
  });
  expect(result.project.hit).toBe(1);
  expect(result.covered).toBe(3);
});
it('本地角色核验同时约束目标会议和见证会议，缺少明确结论时不生效', async () => {
  const { checkRoles } = await import('../../../scripts/knowledge/meeting-discovery.js');
  const p = plan();
  const judge = vi.fn().mockResolvedValue(['C', 'A', 'B']);
  const checked = await checkRoles([a, b, d], p, judge);
  expect(judge.mock.calls[0][0]).toHaveLength(3);
  expect(JSON.stringify(judge.mock.calls[0][0])).not.toContain('company');
  const result = discoverScopes('w', [a, b, d], [fact], [], [], checked.allowed);
  expect(result.arrival.map((t) => t.meeting)).toEqual(['03']);
  expect(result.backfill.map((t) => t.meeting)).toEqual(['02', '03']);
  expect(checked.stats).toEqual({ checked: 3, active: 2, other: 1, unknown: 0 });
  const invalid = await checkRoles([a, b, d], p, async () => ['A 应当绑定', 'C', '']);
  expect(discoverScopes('w', [a, b, d], [fact], [], [], invalid.allowed).backfill).toEqual([]);
});
it('机构名能核对原文引句和实体，过滤虚构、跨工作区和悬空事实', async () => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  const f = {
    workspaceId: 'w',
    meetingId: a.id,
    subject: name,
    object: '仓库验收',
    predicate: '负责',
    quote: '蓝天物流负责仓库验收',
    entityType: 'company' as const,
    subjectEntityId: 'e',
    id: 'proof',
    confidence: 0.91,
  };
  const { claims } = await readScopeDiscovery(
    db,
    'w',
    [a],
    [
      f,
      { ...f, quote: '蓝天物流召开新产品发布会' },
      { ...f, workspaceId: 'other' },
      { ...f, meetingId: 'b' },
      { ...f, subjectEntityId: null },
      { ...f, confidence: 0.1 },
    ],
  );
  expect(claims).toEqual([
    { workspaceId: 'w', meetingId: a.id, name, kind: 'client', sourceId: 'proof', entityId: 'e' },
  ]);
});
it('同一主体不同称呼不重复建组，已绑定实体也不另建', () => {
  const docs = [a, b].map((t) => ({ ...t, text: t.text + '又称蓝天快运' }));
  expect(plan(docs, [fact, { ...fact, name: '蓝天快运' }]).backfill).toEqual([]);
  expect(
    plan(
      docs,
      [fact],
      [{ id: 'x', kind: 'client', name: '其他名称', status: 'active', entityId: fact.entityId }],
    ).backfill,
  ).toEqual([]);
});
it('两个明确的新项目互相竞争时均不自动选择', () => {
  const projects = ['黄海港口', '南山机场'];
  const docs = [a, b].map((t) => ({
    ...t,
    title: projects.join(' '),
    text: t.id + projects.join(' '),
    nodes: projects.map((text, i) => ({
      kind: 'mn.commitment',
      actor: 'p',
      key: String(i),
      text: text + '验收',
    })),
  }));
  const claims: SubjectClaim[] = projects.map((label) => ({
    ...fact,
    kind: 'project',
    name: label,
    entityId: label,
  }));
  expect(discoverScopes('w', docs, claims, [], []).arrival).toEqual([]);
  expect(discoverScopes('w', docs, claims, [], []).backfill).toEqual([]);
});
it('新发现的两个名称互相包含时，仅完整名称有执行证据就只建完整名称', () => {
  const short = { ...fact, name: '蓝天', entityId: 'another' };
  const r = plan([a, b], [fact, short]);
  expect(r.arrival.map((t) => t.name)).toEqual([name]);
  expect(r.backfill.map((t) => t.name)).toEqual([name, name]);
});
it('短名称在正文和执行节点中均独立出现时允许两家机构分别参与', () => {
  const short = { ...fact, name: '蓝天', entityId: 'another' };
  const docs = [a, b].map((m) => ({
    ...m,
    text: m.text + '另由蓝天核对发票。',
    nodes: [...m.nodes, { key: 'invoice' + m.id, kind: 'mn.commitment', text: '蓝天核对发票', actor: 'p' }],
  }));
  expect(
    plan(docs, [fact, short])
      .arrival.map((r) => r.name)
      .sort(),
  ).toEqual(['蓝天', name]);
  const onlyBody = docs.map((m, i) => ({ ...m, nodes: [a, b][i].nodes }));
  expect(plan(onlyBody, [fact, short]).arrival.map((r) => r.name)).toEqual([name]);
});
