import { expect, it } from 'vitest';
import { evolutionStudy } from '../../../scripts/knowledge/meeting-evolution.js';
import type { EvolutionInput } from '../../../src/modules/meeting-notes/scope/evolutionGraph.js';

const workspace = 'w';
const docs = ['确定联合试点及验收标准', '东区试点交付样品', '西区调整试点安排', '西区复核试点进度'].map(
  (text, i) => ({
    workspace,
    text,
    id: String(i),
    day: '2026-01-0' + (i + 1),
    when: String(i + 1),
  }),
);
const nodes = docs.map((d) => ({ workspace, key: 'mn.decision:' + d.id, meeting: d.id, at: d.when }));
const branch = (i: number, j = 0) => ({
  workspace,
  from: nodes[i].key,
  to: nodes[j].key,
  id: i + '-' + j,
  meeting: String(i),
  quote: docs[i].text,
  turns: [1],
  at: docs[i].when,
  rel: 'based_on',
});
const seed = { meeting: '1', scope: 'p' };
const input = {
  workspace,
  docs,
  nodes,
  edges: [branch(1), branch(2)] as EvolutionInput['edges'],
  runs: new Map(docs.map((d) => [d.id, d.when])),
  refs: docs.map((d) => ({ meetingId: d.id, scopeId: 'p', kind: 'project' })),
  catalog: ['p', 'q'].map((id) => ({
    workspace,
    id,
    kind: 'project' as const,
    name: 'project' + id,
    status: 'active',
    createdAt: '0',
  })),
  deny: new Set<string>(),
  base: { first: [seed], back: [seed] },
  isolated: [seed],
  isolatedFirst: [seed],
};
function study(patch: Partial<typeof input> = {}) {
  const report = evolutionStudy({ ...input, ...patch });
  return { first: report.first.sharedWork, back: report.back.sharedWork };
}
it('finds two independent responses to one decision once, with no text in the report', () => {
  const result = study({ edges: [...input.edges, { ...branch(2), id: 'again' }] });
  for (const r of [result.first, result.back]) {
    expect(r.exact).toMatchObject({ pairs: 1, hit: 1, gain: { hit: 1 }, covered: 2 });
    expect(r.control.pairs).toBe(0);
    expect(JSON.stringify(r)).not.toContain('试点');
  }
});
it('does not promote different issues in a common old meeting to the same decision', () => {
  const other = { ...nodes[0], key: 'mn.decision:other' };
  const r = study({ nodes: [...nodes, other], edges: [branch(1), { ...branch(2), to: other.key }] }).back;
  expect(r.control.pairs).toBe(1);
  expect(r.exact.pairs + r.context.pairs).toBe(0);
});
it('connects a question and a delivery through their exact underlying decision', () => {
  const q = { ...nodes[0], key: 'mn.question:q' },
    c = { ...nodes[0], key: 'mn.commitment:c' };
  const edges = [
    { ...branch(1), from: 'mn.meeting:1', to: q.key, rel: 're_raises' },
    { ...branch(2), from: 'mn.meeting:2', to: c.key, rel: 'progresses' },
    { ...branch(0), from: q.key, rel: 'blocks', layer: 'L1' as const, id: 'q' },
    { ...branch(0), from: c.key, rel: 'implements', layer: 'L1' as const, id: 'c' },
  ];
  const r = study({ nodes: [...nodes, q, c], edges }).back;
  expect(r.context).toMatchObject({ pairs: 1, hit: 1 });
  expect(r.control.pairs + r.exact.pairs).toBe(0);
  edges[2].quote = 'unverified';
  expect(study({ nodes: [...nodes, q, c], edges }).back.control.pairs).toBe(1);
});
it('separates existing direct links and excludes shared references, invalid quotes and foreign edges', () => {
  expect(study({ edges: [...input.edges, branch(2, 1)] }).back.exact.pairs).toBe(0);
  for (const patch of [{ workspace: 'other' }, { quote: 'bad' }, { turns: [9] }])
    expect(study({ edges: [branch(1), { ...branch(2), ...patch }] }).back.exact.pairs).toBe(0);
  const j = { ...nodes[0], key: 'mn.judgment:j' };
  const reuse = [1, 2].map((i) => ({ ...branch(i), from: 'mn.meeting:' + i, to: j.key, rel: 'reuses' }));
  expect(study({ nodes: [...nodes, j], edges: reuse }).back.exact.pairs).toBe(0);
});
it('excludes same family and same transcript, and keeps backfill separate from late source runs', () => {
  for (const patch of [{ family: '1' }, { text: docs[1].text }])
    expect(study({ docs: docs.map((d) => (d.id === '2' ? { ...d, ...patch } : d)) }).back.exact.pairs).toBe(
      0,
    );
  const r = study({
    runs: new Map([
      ['1', '4'],
      ['2', '3'],
    ]),
  });
  expect(r.first.exact.pairs).toBe(0);
  expect(r.back.exact.pairs).toBe(1);
});
it('does not use a later source or a delayed relation at first arrival', () => {
  for (const patch of [
    { edges: [{ ...branch(1), at: '5' }, branch(2)] },
    { docs: docs.map((d) => (d.id === '1' ? { ...d, when: '4' } : d)) },
  ]) {
    const r = study(patch);
    expect(r.first.exact.pairs).toBe(0);
    expect(r.back.exact.pairs).toBe(1);
  }
});
it('reports opposite outcomes separately without propagating a project between them', () => {
  const a = { ...nodes[0], key: 'mn.assumption:a' };
  const edges = ['confirms', 'falsifies'].map((rel, i) => ({
    ...branch(i + 1),
    from: 'mn.meeting:' + (i + 1),
    to: a.key,
    rel,
  }));
  const r = study({ nodes: [...nodes, a], edges }).back;
  expect(r.exact).toMatchObject({ pairs: 1, opposed: 1, covered: 1 });
});
it('labels grade only frozen choices and vetoes never become evidence', () => {
  const r = study({ refs: input.refs.map((d) => (d.meetingId === '2' ? { ...d, scopeId: 'q' } : d)) }).back;
  expect(r.exact).toMatchObject({ conflict: 1, gain: { conflict: 1 } });
  expect(study({ refs: [] }).back.exact).toMatchObject({ unknown: 1, gain: { unknown: 1 } });
  expect(study({ deny: new Set(['2:p']) }).back.exact).toMatchObject({ excluded: 1, covered: 1 });
});
it('does not let shared origins propagate predictions a second time or pick competing projects', () => {
  const extra = { meeting: '3', scope: 'q' };
  const r = study({ edges: [...input.edges, branch(3)], isolated: [seed, extra] }).back;
  expect(r.exact).toMatchObject({ pairs: 3, competing: 1 });
  const other = { ...nodes[0], key: 'mn.decision:other' };
  const chain = study({
    nodes: [...nodes, other],
    edges: [...input.edges, { ...branch(2), id: 'next', to: other.key }, { ...branch(3), to: other.key }],
  }).back;
  expect(chain.exact.covered).toBe(2);
});
