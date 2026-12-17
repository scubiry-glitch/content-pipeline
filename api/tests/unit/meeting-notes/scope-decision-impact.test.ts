import { expect, it } from 'vitest';
import { logicStudy } from '../../../scripts/knowledge/meeting-story-logic.js';
import { decisionImpact } from '../../../src/modules/meeting-notes/scope/decisionImpact.js';
import type { EvolutionInput } from '../../../src/modules/meeting-notes/scope/evolutionGraph.js';

function fixture() {
  const workspace = 'w';
  const docs = [
    '展馆开放前提是供电达标',
    '东馆按原定开馆方案发售门票',
    '东馆首批门票安排配送',
    '复测未达标，推翻原开馆方案',
    '西馆下月再开售',
  ].map((text, i) => ({
    workspace,
    text,
    id: String(i),
    day: '2026-02-0' + (i + 1),
    when: String(i + 1),
  }));
  const node = (i: number, k: string) => ({
    workspace,
    meeting: String(i),
    key: 'mn.' + k,
    at: docs[i].when,
  });
  const nodes = [
    node(0, 'decision:root'),
    node(1, 'decision:east'),
    node(2, 'decision:delivery'),
    node(3, 'decision:change'),
    node(4, 'decision:future'),
    node(0, 'assumption:power'),
    node(1, 'commitment:ticket'),
    node(1, 'decision:other'),
    node(1, 'commitment:unrelated'),
    node(0, 'question:permit'),
  ];
  const link = (i: number, j: number, rel: string, local = false) => {
    const a = nodes[i],
      b = nodes[j];
    return {
      workspace,
      meeting: a.meeting,
      at: a.at,
      from: a.key,
      to: b.key,
      id: i + '-' + j,
      rel,
      layer: local ? ('L1' as const) : ('L2' as const),
      turns: [1],
      quote: docs[Number(a.meeting)].text,
    };
  };
  const edges: EvolutionInput['edges'] = [
    link(1, 0, 'based_on'),
    link(2, 1, 'based_on'),
    link(3, 0, 'supersedes'),
    link(4, 0, 'based_on'),
    link(5, 0, 'underpins', true),
    link(6, 1, 'implements', true),
    link(8, 7, 'implements', true),
    link(9, 0, 'blocks', true),
  ];
  const graph: EvolutionInput = {
    workspace,
    docs,
    nodes,
    edges,
    runs: new Map(docs.map((d) => [d.id, d.when])),
  };
  return { graph, link };
}
function effects(graph: EvolutionInput, first: boolean) {
  return decisionImpact(graph, first).filter((r) => r.action !== 'relatedWork');
}
it('follows the affected decision and its own delivery, never a sibling topic or a future plan', () => {
  const { graph } = fixture();
  const result = effects(graph, false);
  expect(result.map((r) => r.target).sort()).toEqual([
    'mn.commitment:ticket',
    'mn.decision:delivery',
    'mn.decision:east',
  ]);
  expect(result.find((r) => r.target.endsWith(':ticket'))).toMatchObject({
    trigger: 'supersedes',
    path: ['3-0', '1-0', '6-1'],
    meeting: '3',
    prior: '1',
  });
});
it.each([
  ['falsifies', 5, 'review'],
  ['re_raises', 9, 'checkBlocker'],
  ['resolves', 9, 'checkRelease'],
  ['confirms', 5, 'context'],
] as const)('distinguishes %s from a claim about the cause', (rel, index, action) => {
  const { graph, link } = fixture();
  graph.edges[2] = { ...link(3, index, rel), from: rel === 'resolves' ? graph.nodes[3].key : 'mn.meeting:3' };
  expect(effects(graph, true).find((x) => x.target.endsWith(':east'))).toMatchObject({
    action,
    path: ['3-' + index, index + '-0', '1-0'],
  });
  graph.edges.find((e) => e.from === graph.nodes[index].key)!.quote = '不存在的证据';
  expect(effects(graph, false)).toEqual([]);
});
it('keeps progress on a task local to that task and does not turn transfer of experience into dependency', () => {
  const { graph, link } = fixture();
  graph.edges[2] = { ...link(3, 6, 'progresses'), from: 'mn.meeting:3' };
  expect(effects(graph, false)).toEqual([]);
  graph.edges[2] = link(3, 0, 'supersedes');
  graph.edges[0].rel = 'reaffirms';
  expect(effects(graph, false)).toEqual([]);
});
it.each([
  'unavailable',
  'lateEdge',
  'lateNode',
  'missingRun',
  'copy',
  'otherWorkspace',
  'revised',
  'sameDay',
])('rejects %s at the trigger cutoff', (issue) => {
  const { graph } = fixture();
  if (issue === 'unavailable') graph.docs[1].when = '5';
  if (issue === 'lateEdge') graph.edges[0].at = '5';
  if (issue === 'lateNode') graph.nodes[0].at = '5';
  if (issue === 'missingRun') graph.runs = new Map();
  if (issue === 'copy') graph.docs[1].family = graph.docs[3].family = 'copy';
  if (issue === 'otherWorkspace') graph.edges[0].workspace = 'z';
  if (issue === 'revised') graph.docs[1].text = '原话修订';
  if (issue === 'sameDay') graph.docs[1].day = graph.docs[3].day;
  expect(effects(graph, true)).toEqual([]);
  if (['unavailable', 'lateEdge', 'lateNode', 'missingRun'].includes(issue))
    expect(effects(graph, false)).toHaveLength(3);
});
it('avoids double-counting on convergence and omits already replaced subtrees', () => {
  const { graph, link } = fixture();
  graph.edges.push(link(2, 0, 'based_on'));
  expect(effects(graph, false).filter((r) => r.target.endsWith(':delivery'))).toHaveLength(1);
  graph.edges.pop();
  graph.edges.push(link(2, 1, 'supersedes'));
  expect(effects(graph, false).map((r) => [r.meeting, r.target])).toEqual([['2', 'mn.commitment:ticket']]);
});
it('counts project disagreement on distinct pairs after tracing the downstream items', () => {
  const { graph } = fixture();
  const refs = ['p', 'p', 'q', 'p'].map((scopeId, i) => ({ meetingId: String(i), scopeId, kind: 'project' }));
  const stats = logicStudy(graph, [], { refs, deny: new Set(), bindings: [] }).impact;
  expect(stats.back.review).toMatchObject({
    items: 3,
    events: 1,
    byProject: { unidentified: { total: 2, hit: 1, conflict: 1 } },
  });
  expect(stats.first.review.items).toBe(3);
  expect(JSON.stringify(stats)).not.toMatch(/东馆|mn\.|ticket/);
});

it('keeps a new decision based on the same parent separate from a reversal', () => {
  const { graph } = fixture();
  graph.edges[2].rel = 'based_on';
  expect(
    decisionImpact(graph, false)
      .filter((r) => r.meeting === '3')
      .map((r) => r.action),
  ).toEqual(['relatedWork', 'relatedWork', 'relatedWork']);
});
it('does not reopen tasks that were already completed before a change', () => {
  const { graph, link } = fixture();
  graph.edges.push({ ...link(2, 6, 'completes'), from: 'mn.meeting:2' });
  expect(effects(graph, true).filter((r) => r.target.endsWith(':ticket'))).toEqual([]);
  graph.edges.at(-1)!.at = '5';
  expect(effects(graph, true).filter((r) => r.target.endsWith(':ticket'))).toHaveLength(1);
});

it('separates new links from pairs already directly associated by other facts', () => {
  const { graph, link } = fixture();
  const study = () => logicStudy(graph, [], { refs: [], bindings: [], deny: new Set() }).impact.back.review;
  expect(study().newPairs?.unidentified.total).toBe(2);
  graph.edges.push(link(3, 7, 'reaffirms'));
  expect(study().newPairs?.unidentified.total).toBe(1);
  expect(study().byProject?.unidentified.total).toBe(2);
  graph.edges.at(-1)!.at = '5';
  expect(
    logicStudy(graph, [], { refs: [], bindings: [], deny: new Set() }).impact.first.review.newPairs
      ?.unidentified.total,
  ).toBe(2);
});
