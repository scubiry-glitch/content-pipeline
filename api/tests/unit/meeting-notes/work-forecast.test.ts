import { expect, it, vi } from 'vitest';
import { studyWork } from '../../../scripts/knowledge/meeting-work-forecast.js';
const raw = '松林本周水泵已经交付工厂';
function doc(id: string, day: string, items: string[]) {
  const nodes = items.map((t, i) => ({
    kind: 'mn.commitment',
    key: id + i,
    actor: 'rosterPerson',
    text: t,
    quote: t,
    originalAction: true,
    sourceText: t,
  }));
  return {
    workspace: 'w',
    id,
    day,
    when: day,
    family: id,
    title: '',
    text: items.join('\n\n'),
    nodes,
    goals: ['桥梁试验'],
    links: new Set<string>(),
  };
}
const before = doc('before', '1', ['准备进行水泵的交付']);
const prior = doc('prior', '2', ['松林本次安排水泵交付', '计划进行桥梁试验']);
const next = doc('next', '3', [raw]);
const docs = [before, prior, next];
const edge = {
  workspaceId: 'w',
  meeting: 'next',
  prior: 'prior',
  source: 'mn.meeting:next',
  target: 'prior0',
  quote: raw,
  rel: 'progresses',
  id: 'edge',
};
const input = {
  workspace: 'w',
  docs,
  edges: [edge],
  names: ['松林'],
  anchors: docs.flatMap((d) =>
    d.nodes.map((n, i) => ({ workspace: 'w', meeting: d.id, key: n.key, turns: [i + 1] })),
  ),
  refs: [
    { meetingId: prior.id, scopeId: 'a', kind: 'project' },
    { meetingId: next.id, scopeId: 'b', kind: 'project' },
  ],
  deny: new Set<string>(),
};
const encode = vi.fn(async (xs: string[]) => xs.map((s) => [s.includes('水泵') ? [1, 0] : [0, 1]]));
const judge = vi.fn(async (xs: { 行动: string; 原话: string }[]) =>
  xs.map((x) => (x.行动.includes('水泵') ? 'Y' : 'N')),
);
const run = (patch: Partial<Parameters<typeof studyWork>[0]> = {}) =>
  studyWork({ ...input, ...patch }, encode, judge);
it('freezes the old meeting before checking future quotes or membership and measures project transfer separately', async () => {
  const r = await run();
  expect(r.first.commitment).toMatchObject({ groups: 1, random: 0.5, repeat: 1, focus: 0, sameOwner: 1 });
  expect(r.first.after).toMatchObject({ cases: 1, within: 1, onlyTrue: 1 });
  expect(r.first.after.boundary).toMatchObject({ conflict: 1 });
  expect(JSON.stringify([encode.mock.calls, judge.mock.calls])).not.toContain('松林');
  expect(JSON.stringify(r)).not.toMatch(/prior0|水泵|松林|rosterPerson/);
  const x = await run({ refs: [] });
  expect(x.first.after.boundary.unknown).toBe(1);
  expect(x.first.commitment).toEqual(r.first.commitment);
});
it('prevents copies, a later import, another workspace or a same-day action from contributing prior evidence', async () => {
  for (const patch of [
    { family: prior.id },
    { text: prior.text },
    { workspace: 'else' },
    { day: '2' },
    { when: '2' },
  ]) {
    const r = await run({ docs: [{ ...before, ...patch }, prior, next] });
    expect(r.first.commitment.repeat).toBe(0);
    expect(r.first.commitment.sameOwner).toBe(0);
  }
});
it('keeps event chronology and arrival chronology separate', async () => {
  const r = await run({ docs: [before, prior, { ...next, when: '1' }] });
  expect(r.first.after.cases).toBe(0);
  expect(r.archive.after.cases).toBe(1);
});
it('requires matching workspace, independent later source, anchored action and quote in later body', async () => {
  for (const patch of [
    { edges: [{ ...edge, workspaceId: 'else' }] },
    { edges: [{ ...edge, quote: '记录中不存在的原话' }] },
    { edges: [{ ...edge, rel: 'based_on' }] },
    { docs: [before, prior, { ...next, day: '2' }] },
    { docs: [before, prior, { ...next, family: prior.id }] },
    { anchors: input.anchors.map((a) => ({ ...a, workspace: 'else' })) },
    { docs: [before, prior, { ...next, workspace: 'else' }] },
  ]) {
    expect((await run(patch)).archive.after.cases).toBe(0);
  }
});
it('does not count repeated links or use another referenced action as a negative', async () => {
  const r = await run({ edges: [edge, { ...edge, id: 'other' }] });
  expect(r.first.after.cases).toBe(1);
  const both = await run({ edges: [edge, { ...edge, target: 'prior1', id: 'other' }] });
  expect(both.first.commitment.groups).toBe(0);
  expect(both.first.after.cases).toBe(0);
});
it('retains abstention and prevents denied or conflicting memberships from indicating a match', async () => {
  const denied = await run({ deny: new Set(['prior:a']) });
  expect(denied.first.after.boundary.unknown).toBe(1);
  const mixed = await run({ refs: [...input.refs, { meetingId: prior.id, scopeId: 'b', kind: 'project' }] });
  expect(mixed.first.after.boundary.ambiguous).toBe(1);
  const abstain = await studyWork(input, encode, async (xs) => xs.map(() => 'N'));
  expect(abstain.first.after.neither).toBe(1);
  expect(abstain.first.after.verified.conflict).toBe(0);
});

import { optimalSum, matchWorksets } from '../../../scripts/knowledge/meeting-work-alignment.js';
it('solves the whole assignment including the case where greedy matching loses the second job', () => {
  expect(
    optimalSum([
      [9, 8],
      [8, 0],
    ]),
  ).toBe(16);
  expect(optimalSum([[9], [8], [-2]])).toBe(9);
  expect(optimalSum([[-1, -2]])).toBe(0);
  expect(optimalSum([])).toBe(0);
});
it('a pair of independent matches can beat one perfect match and a single old task cannot support two new ones', () => {
  const view = (d: typeof prior, vs: number[][]) => vs.map((vector) => ({ d, vector }));
  const actions = [
    ...view(before, [
      [1, 0, 0],
      [0, 0, 1],
    ]),
    ...view(prior, [
      [0.8, 0, 0.6],
      [0, 0.6, 0.8],
    ]),
    ...view(next, [
      [1, 0, 0],
      [0, 1, 0],
    ]),
  ];
  const links = matchWorksets('w', actions, true);
  expect(links.get(next)?.single).toBe(before);
  expect(links.get(next)?.joint).toBe(prior);
  const other = { ...prior, workspace: 'x' };
  expect(
    matchWorksets(
      'w',
      [
        ...actions,
        ...view(other, [
          [1, 0, 0],
          [0, 1, 0],
        ]),
      ],
      true,
    ).get(next)?.joint,
  ).toBe(prior);
});
it('aligns only independent older meetings and abstains on identical scores', () => {
  const input = [before, prior, next].map((d) => ({ d, vector: [1, 0] }));
  expect(matchWorksets('w', input, true).get(next)?.joint).toBeUndefined();
  const delayed = { ...before, when: '3' };
  const changed = [
    { d: delayed, vector: [1, 0] },
    { d: prior, vector: [0, 1] },
    { d: next, vector: [1, 0] },
  ];
  expect(matchWorksets('w', changed, true).get(next)?.joint).toBeUndefined();
  expect(matchWorksets('w', changed, false).get(next)?.joint).toBe(delayed);
});
it('reports decisions separately from commitments without counting affiliation as correct', async () => {
  const x = docs.map((d) => ({ ...d, nodes: d.nodes.map((n) => ({ ...n, kind: 'mn.decision' })) }));
  const r = await run({ docs: x, edges: [{ ...edge, source: 'next0', rel: 'reaffirms' }] });
  expect(r.first.relations.reaffirms).toBe(1);
  expect(r.first.relations.based_on).toBe(0);
  expect(r.first.decision.groups).toBe(1);
  expect(r.first.commitment.groups).toBe(0);
  expect(r.first.alignment.referenced).toBe(1);
});
it('separates an invalid review from a rejected alternative and reports the source even when no labels are known', async () => {
  const r = await studyWork(input, encode, async (xs) => xs.map((_, i) => (i ? '?' : 'Y')));
  expect(r.first.after.invalid).toBe(1);
  expect(r.first.after.onlyTrue).toBe(0);
  expect(r.first.after.verified.conflict).toBe(0);
});
it('the work alignment is unchanged when later links or reference labels are withheld', async () => {
  const r = await run({ edges: [], refs: [] });
  const linked = await run();
  expect(r.first.alignment.joint.selected).toBe(linked.first.alignment.joint.selected);
  expect(r.first.alignment.single.selected).toBe(linked.first.alignment.single.selected);
  expect(r.first.alignment.referenced).toBe(0);
});
