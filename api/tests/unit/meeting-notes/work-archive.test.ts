import { expect, it } from 'vitest';
import { replayWorkArchive } from '../../../scripts/knowledge/meeting-work-archive.js';

const record = (id: string, when: string, actor = 'alice') => {
  const text = '确认移交归档的交付成果' + id;
  return {
    id,
    workspace: 'w',
    when,
    day: when,
    family: id,
    text,
    nodes: [
      {
        key: 'mn.commitment:' + id,
        kind: 'mn.commitment',
        sourceText: text,
        text,
        quote: text,
        originalAction: true,
        actor,
      },
    ],
  };
};
const a = record('a', '1'),
  b = record('b', '3'),
  c = record('c', '4');
const edge = (d: typeof a, prior: typeof a, rel = 'same_as') => ({
  workspace: 'w',
  meeting: d.id,
  source: d.nodes[0].key,
  target: prior.nodes[0].key,
  quote: d.text,
  turns: [1],
  rel,
});
const archive = (d: typeof a, scopeId = 'confidential') => ({
  meetingId: d.id,
  scopeId,
  kind: 'project',
  confirmed: true,
  boundAt: d.when + '1',
});
const project = (id: string) => ({ workspace: 'w', id, kind: 'project', status: 'active', createdAt: '0' });
const data = {
  workspace: 'w',
  docs: [a, b, c],
  edges: [edge(b, a), edge(c, b)],
  anchors: [a, b, c].map((d) => ({ workspace: 'w', meeting: d.id, key: d.nodes[0].key, turns: [1] })),
  catalog: [project('confidential'), project('other')],
  refs: [archive(a), archive(b), archive(c, 'other')],
  deny: new Set<string>(),
  covered: { first: new Set(['a']), back: new Set(['a']) },
};
const run = (p: Partial<Parameters<typeof replayWorkArchive>[0]> = {}) =>
  replayWorkArchive({ ...data, ...p });
it('counts visible meetings once and never treats agreement as authority to auto-bind', () => {
  const r = run();
  expect(r.first.project).toEqual({ hit: 1, conflict: 1, unknown: 0, ambiguous: 0 });
  expect(r.first.upper).toBe(3);
  expect(r.first.baseline).toBe(1);
  expect(r.back.project.hit).toBe(1);
  expect(JSON.stringify(r)).not.toMatch(/alice|confidential|归档|mn.commitment/);
});
it('requires both independent archives and strictly earlier ingestion at first pass, with no self-training through intermediate predictions', () => {
  const r = run({ refs: [{ ...archive(a), boundAt: '3' }] });
  expect(r.first.picked).toBe(0);
  expect(r.back.project.unknown).toBe(1);
  expect(r.back.picked).toBe(1);
  expect(run({ docs: [{ ...a, when: '3' }, b] }).first.upper).toBe(1);
  expect(run({ docs: [a, b], catalog: [{ ...project('confidential'), createdAt: '3' }] }).first.picked).toBe(
    0,
  );
});
it('separates simulation with historical labels from records with an operator and binding time', () => {
  const r = run({ refs: [{ ...archive(a), confirmed: false }, archive(c)] });
  expect(r.back.picked).toBe(0);
  expect(r.hindsight.project.unknown).toBe(1);
  expect(run({ refs: [{ ...archive(a), boundAt: '' }] }).back.picked).toBe(0);
});
it('excludes duplicate transcripts, alternate renditions, foreign anchors and foreign workspaces', () => {
  for (const x of [
    { ...a, family: 'b' },
    { ...a, text: b.text },
    { ...a, workspace: 'x' },
  ])
    expect(run({ docs: [x, b] }).back.picked).toBe(0);
  expect(run({ anchors: data.anchors.slice(1) }).back.picked).toBe(1);
  expect(run({ anchors: data.anchors.map((t) => ({ ...t, workspace: 'x' })) }).first.picked).toBe(0);
  expect(run({ edges: [{ ...edge(b, a), workspace: 'x' }] }).back.picked).toBe(0);
  expect(() => run({ workspace: '' })).toThrow(/workspace/);
});
it('checks relation evidence separately from node evidence and keeps progress reports out of identity', () => {
  const r = run({ edges: [{ ...edge(b, a), turns: [4] }, edge(c, b, 'progresses')] });
  expect(r.first.picked).toBe(0);
  expect(r.first.linked).toBe(1);
  expect(r.first.valid).toBe(0);
});
it('blocks changes of responsible person, including reverse transfer on later archival', () => {
  const r = run({ docs: [a, record('b', '3', 'bob'), c] });
  expect(r.first.actorChanged).toBe(2);
  expect(r.back.picked).toBe(0);
  expect(r.reverse.picked).toBe(0);
});
it('does not confuse two descendants in one meeting with two independent confirmations', () => {
  const extra = { ...b.nodes[0], key: 'mn.commitment:extra' };
  const r = run({
    docs: [a, { ...b, nodes: [...b.nodes, extra] }],
    anchors: [...data.anchors, { ...data.anchors[1], key: extra.key }],
    edges: [edge(b, a), { ...edge(b, a), source: extra.key }],
  });
  expect(r.first.fork).toBe(1);
  expect(r.first.picked).toBe(0);
});
it('keeps conflicting source projects, vetoes and missing references separate', () => {
  expect(run({ refs: [archive(a), archive(a, 'other')] }).first.contested).toBe(1);
  expect(run({ deny: new Set(['b:confidential']) }).first.picked).toBe(0);
  expect(run({ refs: [archive(a)] }).first.project.unknown).toBe(1);
  expect(run({ refs: [archive(a), archive(b), archive(b, 'other')] }).first.project.ambiguous).toBe(1);
});
it('reports later archives for earlier meetings separately from forward propagation', () => {
  const r = run({ refs: [archive(c)], covered: { first: new Set<string>(), back: new Set<string>() } });
  expect(r.reverse.project.unknown).toBe(1);
  expect(r.back.picked).toBe(0);
  expect(r.reverse.picked).toBe(1);
});
it('cannot project a merged item back into either of its parents', () => {
  const r = run({ edges: [edge(c, a), edge(c, b)], covered: { first: new Set(), back: new Set() } });
  expect(r.back.merge).toBe(1);
  expect(r.reverse.merge).toBe(2);
  expect(r.reverse.picked).toBe(0);
});
it('measures optimistic reach even through untrusted links without treating it as a prediction', () => {
  const r = run({
    edges: [],
    network: [
      { workspace: 'w', meeting: 'b', prior: 'a' },
      { workspace: 'w', meeting: 'c', prior: 'b' },
    ],
  });
  expect(r.optimistic.first).toMatchObject({ reachable: 3, notReached: 0, rootsNeeded: 0 });
  expect(r.optimistic.back).toMatchObject({ reachable: 3, notReached: 0, rootsNeeded: 0, mixed: 1 });
  expect(r.back.picked).toBe(0);
});
it('keeps unrelated groups apart, excludes same-family hops, and allows only earlier ingress in the forward bound', () => {
  const r = run({
    docs: [a, { ...b, when: '4' }, c],
    network: [
      { workspace: 'other', meeting: 'b', prior: 'a' },
      { workspace: 'w', meeting: 'c', prior: 'b' },
    ],
  });
  expect(r.optimistic.first).toMatchObject({ reachable: 1, notReached: 2, rootsNeeded: 2 });
  expect(r.optimistic.back).toMatchObject({ reachable: 1, notReached: 2, rootsNeeded: 1 });
  expect(
    run({ docs: [a, { ...b, family: 'a' }], network: [{ workspace: 'w', meeting: 'b', prior: 'a' }] })
      .optimistic.back.reachable,
  ).toBe(1);
});
it('uses integer 95% coverage and never counts an isolated prediction as a seed', () => {
  const docs = Array.from({ length: 20 }, (_, i) => record('new' + i, '5'));
  const r = run({ docs });
  expect(r.optimistic.first.rootsNeeded).toBe(19);
  expect(r.optimistic.back.rootsNeeded).toBe(19);
});
