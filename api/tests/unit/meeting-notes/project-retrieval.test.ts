import { it, expect, vi } from 'vitest';
import {
  indexExecution,
  retrieveProjects,
} from '../../../src/modules/meeting-notes/scope/projectRetrieval.js';
import type {
  BusinessMeeting,
  BusinessScope,
} from '../../../src/modules/meeting-notes/scope/businessScope.js';
const p: BusinessScope = { id: 'p', kind: 'project', status: 'active', name: '星云工程' };
const q = { ...p, id: 'q', name: '绿洲方案' };
function doc(id: string, name = '', when = '01'): BusinessMeeting {
  const focus = '北区仓库冷柜验收';
  return {
    id,
    when,
    family: id,
    title: name + '工作汇报',
    text: id + '讨论' + name + focus + '及温度记录',
    goals: [focus],
    links: new Set(),
    nodes: [
      { kind: 'mn.decision', key: 'd' + id, text: name + '确认北区仓库冷柜验收' },
      { kind: 'mn.commitment', key: 'c' + id, text: '周末提供温度记录' },
    ],
  };
}
const a = doc('a', p.name),
  b = doc('b', p.name, '02'),
  m = doc('m', '', '03');
const vector = async (texts: string[]) => texts.map(() => [[1, 0]]);
const ranks = new Map([
  ['a', 'p'],
  ['b', 'p'],
  ['m', 'p'],
]);
async function run(docs = [a, b, m], first = true, deny: string[] = [], catalog = [p, q], rank = ranks) {
  const index = await indexExecution(
    'w',
    docs.map((t) => ({ ...t, workspace: 'w' })),
    vector,
  );
  return retrieveProjects(index, catalog, new Set(deny), rank, first);
}
it('requires two independent sources when the project name is missing and retains the execution trail', async () => {
  const out = await run();
  expect(out.choices.find((t) => t.meeting === 'm')).toMatchObject({
    scope: 'p',
    unnamed: true,
    evidence: expect.arrayContaining([
      { prior: 'a', from: 'dm', to: 'da' },
      { prior: 'b', from: 'dm', to: 'db' },
    ]),
  });
  expect((await run([a, m])).choices).toEqual([]);
});
it('allows one focused anchor when the meeting independently names the project', async () => {
  expect((await run([a, doc('m', p.name, '03')])).choices).toMatchObject([
    { meeting: 'm', scope: 'p', unnamed: false },
  ]);
});
it('rejects project names elsewhere in the body or attached to a different execution node', async () => {
  const named = { ...m, text: m.text + p.name };
  const otherNode = {
    ...named,
    nodes: [...m.nodes, { kind: 'mn.decision', key: 'extra', text: p.name + '聘请顾问' }],
  };
  const conflict = { ...doc('m', p.name, '03'), text: named.text + '。另有' + q.name };
  for (const target of [named, otherNode, conflict]) expect((await run([a, target])).choices).toEqual([]);
});
it('never sends foreign or undated records to the encoder and separates decision from promise', async () => {
  const encode = vi.fn(vector);
  const idx = await indexExecution(
    'w',
    [
      { ...a, workspace: 'z' },
      { ...b, when: '', workspace: 'w' },
      { ...m, workspace: 'w' },
    ],
    encode,
  );
  expect(encode).toHaveBeenCalledWith(m.nodes.map((n) => n.text));
  expect(retrieveProjects(idx, [p], new Set(), ranks, false).near.get('m')).toEqual([]);
});
it('collapses multiple versions and removes own family before limiting to five', async () => {
  const copies = Array.from({ length: 8 }, (_, i) => ({ ...a, id: 'v' + i }));
  const out = await run([...copies, a, { ...b, family: 'm' }, m]);
  expect(out.near.get('m')).toHaveLength(1);
  expect(out.choices.filter((x) => x.meeting === 'm')).toEqual([]);
  expect((await run([m, b, a])).near).toEqual((await run()).near);
});
it('does not consult simultaneous or future records on arrival', async () => {
  const docs = [a, { ...b, when: '03' }, m];
  expect((await run(docs)).near.get('m')).toEqual(['a']);
  expect((await run(docs, false)).choices.some((x) => x.meeting === 'm')).toBe(true);
});
it('does not let a competing project lose just because its semantic rank differs', async () => {
  const c = doc('c', q.name);
  expect((await run([a, b, c, m])).choices.some((t) => t.meeting === 'm')).toBe(false);
  expect(
    (await run([a, b, { ...m, goals: [q.name, ...m.goals] }])).choices.some((t) => t.meeting === 'm'),
  ).toBe(false);
});
it('respects source and target exclusions, rank mismatch, ambiguous identity and disabled projects', async () => {
  for (const denied of [['a:p'], ['m:p']])
    expect((await run(undefined, true, denied)).choices.some((t) => t.meeting === 'm')).toBe(false);
  for (const cat of [[{ ...p, status: 'archived' }], [p, { ...q, aliases: [p.name] }]])
    expect((await run(undefined, true, [], cat)).choices).toEqual([]);
  expect((await run(undefined, true, [], [p], new Map([['m', 'q']]))).choices).toEqual([]);
});
it('similar language alone, unsupported work and a single stream cannot authorize a link', async () => {
  for (const target of [
    { ...m, text: '商讨其他计划' },
    { ...m, goals: [] },
    { ...m, nodes: m.nodes.slice(0, 1) },
    { ...m, text: m.text + '。不涉及星云工程。' },
  ])
    expect((await run([a, b, target])).choices.some((t) => t.meeting === 'm')).toBe(false);
});
it('ranks the two streams independently and rejects an unrelated commitment', async () => {
  const idx = await indexExecution(
    'w',
    [a, b, m].map((t) => ({ ...t, workspace: 'w' })),
    async (texts) => texts.map((_, i) => [i === 5 ? [0, 1] : [1, 0]]),
  );
  expect(retrieveProjects(idx, [p], new Set(), ranks, true).choices.some((t) => t.meeting === 'm')).toBe(
    false,
  );
});

it('audits unnamed targets only after prediction, without exposing records or confusing missing references with conflict', async () => {
  const { retrievalReach } = await import('../../../scripts/knowledge/meeting-work.js');
  const input = [a, b, m, { ...m, id: 'empty' }];
  const refs = ['a', 'b', 'm'].map((meetingId) => ({ meetingId, scopeId: 'p', kind: 'project' }));
  const near = new Map([['m', ['b', 'a']]]);
  const stats = retrievalReach(input, [p], near, refs, new Set(['b:p']));
  expect(stats).toEqual({
    unnamed: 1,
    retrieved: 1,
    nearestSame: 0,
    nearestOther: 0,
    nearestUnknown: 1,
    same: 1,
    named: 1,
    both: 1,
  });
  expect(retrievalReach(input, [p], near, refs, new Set(['m:p'])).unnamed).toBe(0);
});
