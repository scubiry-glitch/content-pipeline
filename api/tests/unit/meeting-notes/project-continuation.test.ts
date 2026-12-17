import { it, expect, vi } from 'vitest';
import {
  projectContinuation,
  type ProjectEdge,
} from '../../../src/modules/meeting-notes/scope/projectContinuation.js';
import { readProjectFacts } from '../../../src/modules/meeting-notes/scope/projectFacts.js';
import type {
  BusinessMeeting,
  BusinessScope,
} from '../../../src/modules/meeting-notes/scope/businessScope.js';
const project: BusinessScope = { id: 'p', name: '晨星工程', status: 'active', kind: 'project' };
const other: BusinessScope = { ...project, id: 'q', name: '青石计划' };
const phrase = '北区仓库的冷柜验收';
const older: BusinessMeeting = {
  id: 'a',
  family: 'first',
  when: '01',
  title: '晨星工程季度评审',
  text: '晨星工程已委托北区仓库的冷柜验收。',
  goals: ['确认北区仓库的冷柜验收'],
  nodes: [{ key: 'mn.decision:d', kind: 'mn.decision', text: '晨星工程确认北区仓库的冷柜验收' }],
  links: new Set(),
};
const quote = '继续北区仓库的冷柜验收';
const newer: BusinessMeeting = {
  id: 'b',
  family: 'second',
  when: '02',
  title: '周会',
  text: '本周继续北区仓库的冷柜验收。',
  goals: ['完成北区仓库的冷柜验收'],
  nodes: [{ key: 'mn.decision:e', kind: 'mn.decision', text: '周三完成北区仓库的冷柜验收' }],
  links: new Set(['a']),
};
const edge: ProjectEdge = {
  workspaceId: 'w',
  id: 'r',
  meeting: 'b',
  prior: 'a',
  rel: 'reaffirms',
  source: 'mn.decision:e',
  target: 'mn.decision:d',
  quote,
};
const rank = new Map([
  ['a', 'p'],
  ['b', 'p'],
]);
function run(
  rows = [older, newer],
  edges = [edge],
  first = true,
  deny: string[] = [],
  ranks = rank,
  catalog = [project, other],
) {
  return projectContinuation('w', rows, edges, catalog, new Set(deny), ranks, first);
}
it('通过同一决策的原文、工作对象、目标和语义首选恢复未具名项目，保留两端节点', () => {
  expect(run()).toMatchObject([
    {
      meeting: 'b',
      scope: 'p',
      prior: 'a',
      edge: 'r',
      from: 'mn.decision:e',
      to: 'mn.decision:d',
      reason: 'relation',
      unnamed: true,
    },
  ]);
  expect(run([newer, older], [edge, edge])).toEqual(run());
});
it.each([
  { quote: '未提到的内容' },
  { quote: '' },
  { workspaceId: 'other' },
  { source: 'mn.decision:d' },
  { target: 'mn.decision:missing' },
  { rel: 'reuses' },
  { prior: 'other' },
  { meeting: 'other' },
  { id: '' },
])('不继承失效、跨区、角色错误或没有原文的关系 %o', (patch) => {
  expect(run(undefined, [{ ...edge, ...patch }])).toEqual([]);
});
it('另一个执行节点内容相似不能代替本次关系指向的动作', () => {
  const wrong = {
    ...older,
    nodes: [
      { ...older.nodes[0], text: '晨星工程更新门店海报' },
      { ...older.nodes[0], key: 'mn.decision:x' },
    ],
  };
  expect(run([wrong, newer])).toEqual([]);
  const wrongSource = {
    ...newer,
    nodes: [
      { ...newer.nodes[0], text: '开通报销系统' },
      { ...newer.nodes[0], key: 'mn.decision:y' },
    ],
  };
  expect(run([older, wrongSource])).toEqual([]);
});
it('决策、承诺、同场复本都不能绕过人工排除、竞争项目或失效分组', () => {
  for (const key of ['a:p', 'b:p']) expect(run(undefined, undefined, true, [key])).toEqual([]);
  expect(run([older, { ...newer, goals: [other.name + phrase] }])).toEqual([]);
  expect(run([older, { ...newer, text: newer.text + '不属于晨星工程。' }])).toEqual([]);
  expect(run(undefined, undefined, true, [], rank, [{ ...project, status: 'archived' }])).toEqual([]);
  expect(run(undefined, undefined, true, [], rank, [project, { ...other, aliases: [project.name] }])).toEqual(
    [],
  );
  expect(
    run(
      undefined,
      undefined,
      true,
      [],
      new Map([
        ['a', 'p'],
        ['b', 'q'],
      ]),
    ),
  ).toEqual([]);
});
it('首次严格按入库时间，回标允许补录的前序节点，缺失日期不猜', () => {
  const late = { ...older, when: '03' };
  expect(run([late, newer])).toEqual([]);
  expect(run([late, newer], [edge], false)).toHaveLength(1);
  expect(run([{ ...older, when: '02' }, newer])).toEqual([]);
  expect(run([{ ...older, when: '' }, newer], [edge], false)).toEqual([]);
});
it('同场重新利用原始证据，禁止将同场边计成跨会佐证', () => {
  const peer = { ...newer, family: 'first', text: older.text + '本周' + quote + '。' };
  expect(run([older, peer], [])).toMatchObject([
    { reason: 'rendition', meeting: 'b', scope: 'p', unnamed: false },
  ]);
  expect(run([older, peer])).toEqual(run([older, peer], []));
  expect(run([older, { ...peer, text: newer.text }])).toEqual([]);
  expect(run([older, { ...peer, nodes: [{ ...peer.nodes[0], text: '整理店内海报' }] }])).toEqual([]);
  expect(run([older, peer], [], true, ['b:p'])).toEqual([]);
});
it('不允许自动选择向第三场扩散', () => {
  const later = {
    ...newer,
    id: 'c',
    family: 'third',
    when: '03',
    text: '新通知' + quote,
    nodes: [{ ...newer.nodes[0], key: 'mn.decision:f' }],
  };
  const next = {
    ...edge,
    id: 'next',
    meeting: 'c',
    prior: 'b',
    source: 'mn.decision:f',
    target: 'mn.decision:e',
  };
  expect(
    run([older, newer, later], [edge, next], true, [], new Map([...rank, ['c', 'p']])).map((t) => t.meeting),
  ).toEqual(['b']);
});
it('读取关系只保留所属工作区可见、活动的具体执行节点，原有召回边不扩大', async () => {
  const row = {
    id: 'b',
    layer: 'L2',
    rel: 'same_as',
    edge_id: 'r',
    quote,
    src_type: 'mn.decision',
    src_id: 'e',
    dst_type: 'mn.decision',
    dst_id: 'd',
  };
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    expect(params).toEqual(['w', ['a', 'b']]);
    expect(sql).toContain('workspace_id=$1');
    if (sql.includes('mn_relations')) {
      expect(sql).toContain("status='active'");
      expect(sql).toContain('evidence');
      return { rows: [row, { ...row, dst_id: 'hidden' }, { ...row, id: 'a' }] };
    }
    return {
      rows: [
        { id: 'a', kind: 'mn.decision', node: 'd', body: '旧决策' },
        { id: 'b', kind: 'mn.decision', node: 'e', body: '新决策' },
      ],
    };
  });
  const f = (await readProjectFacts({ query }, 'w', ['a', 'b'])).get('b')!;
  expect(f.edges).toEqual([{ ...edge, rel: 'same_as' }]);
  expect(f.links.size).toBe(0);
});
it('例子不能提供证据，也不抹掉已独立确认的任务，明确否定仍然拦截', () => {
  const background = '举例说明晨星工程以前的预算。';
  const src = { ...older, text: background + older.text };
  expect(run([src, newer])).toHaveLength(1);
  expect(run([{ ...src, text: '例如晨星工程委托' + phrase }, newer])).toEqual([]);
  expect(run([src, { ...newer, text: '举例说明，' + quote + '。' }])).toEqual([]);
  expect(run([src, { ...newer, text: newer.text + '此事不归属晨星工程。' }])).toEqual([]);
});
it('同场两个版本的执行记录引用同一原文片段且目标一致时，标题版本可补足缺失的选择', () => {
  const peer = { ...newer, family: older.family, text: older.text };
  expect(run([older, peer], [], true, [], new Map([['a', 'p']]))).toHaveLength(1);
  expect(
    run(
      [older, peer],
      [],
      true,
      [],
      new Map([
        ['a', 'p'],
        ['b', 'q'],
      ]),
    ),
  ).toEqual([]);
});
it('进展必须核对原承诺，不能拿会议级关系引用无关的决策', () => {
  const from = { ...older, nodes: [{ ...older.nodes[0], kind: 'mn.commitment', key: 'mn.commitment:c' }] };
  const progress = { ...edge, source: 'mn.meeting:b', target: 'mn.commitment:c', rel: 'progresses' };
  expect(run([from, newer], [progress])).toHaveLength(1);
  expect(run([older, newer], [{ ...progress, target: edge.target }])).toEqual([]);
});
it('不能将过滤后的两段话拼成引句，标题里粘贴的原文不能单独支持续会', () => {
  const parts = { ...newer, text: '继续北区仓库。比如其他仓库。的冷柜验收。' };
  expect(run([older, parts], [{ ...edge, quote: '继续北区仓库。的冷柜验收' }])).toEqual([]);
  expect(run([older, { ...newer, title: quote }])).toEqual([]);
});
it('关系审计只报计数，保留冲突，去除同场、重复、驳回和不可见来源', async () => {
  const { relationAudit } = await import('../../../scripts/knowledge/meeting-work.js');
  const same = { ...older, id: 's', family: newer.family };
  const ref = (meetingId: string, scopeId: string) => ({ kind: 'project', meetingId, scopeId });
  const edges = [edge, edge, { ...edge, id: 'copy', prior: 's' }, { ...edge, id: 'h', prior: 'hidden' }];
  const refs = [ref('a', 'p'), ref('b', 'q'), ref('s', 'p')];
  expect(relationAudit([older, newer, same], edges, refs, new Set(), 'w')).toEqual({
    edges: 1,
    meetings: 1,
    agree: 0,
    different: 1,
    noReference: 0,
  });
  expect(relationAudit([older, newer, same], edges, refs, new Set(['a:p']), 'w').noReference).toBe(1);
});
it('相同证据多条关系的追溯选择不受数据库返回顺序影响', () => {
  const second = { ...edge, id: 'z' };
  expect(run([older, newer], [second, edge])).toEqual(run([older, newer], [edge, second]));
});
it('没有入库时间或没有本场执行证据的关联方不能形成项目', () => {
  expect(run([{ ...older, when: '' }, newer])).toEqual([]);
  expect(run([older, { ...newer, nodes: [] }])).toEqual([]);
});
it('来自不同工作区或只存在于隐藏引用的关系不进入匿名计数', async () => {
  const { relationAudit } = await import('../../../scripts/knowledge/meeting-work.js');
  expect(
    relationAudit(
      [older, newer],
      [
        { ...edge, workspaceId: 'elsewhere' },
        { ...edge, id: 'hidden', prior: 'hidden' },
      ],
      [],
      new Set(),
      'w',
    ).edges,
  ).toBe(0);
});
it('按会议统计未具名项目的可追溯范围，屏蔽排除、同场和晚到来源，诊断不参与预测', async () => {
  const { relationReach } = await import('../../../scripts/knowledge/meeting-work.js');
  const prior = { ...older, when: '03' };
  const sample = [prior, newer, { ...newer, id: 'c', family: 'third' }];
  const refs = sample.map((m) => ({ meetingId: m.id, kind: 'project', scopeId: 'p' }));
  const reach = relationReach('w', sample, [project], [edge, edge], refs, new Set(['c:p']));
  expect(reach).toEqual({
    unnamed: 1,
    first: { linked: 0, same: 0, named: 0, both: 0 },
    back: { linked: 1, same: 1, named: 1, both: 1 },
  });
  expect(
    relationReach('w', sample, [{ ...project, aliases: ['冷柜'] }], [edge], refs, new Set()).unnamed,
  ).toBe(0);
  expect(relationReach('w', sample, [project], [edge], refs, new Set(['a:p'])).back.both).toBe(0);
});
