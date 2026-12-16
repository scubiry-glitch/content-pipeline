import { it, expect } from 'vitest';
import { buildCaseIndex } from '../../../scripts/knowledge/meeting-fusion.js';
import type { Layer } from '../../../scripts/knowledge/meeting-stack.js';
const docs = ['a', 'b', 'target'].map((id, i) => {
  const action = i === 1 ? '办理商业土地过户交接' : '交付原型验收清单';
  return {
    workspace: 'w',
    id,
    when: i === 2 ? '4' : '2',
    text: id + ' private ' + action,
    family: id,
    nodes: [{ kind: 'mn.commitment', key: id, originalAction: true, quote: action, sourceText: action }],
  };
});
const refs = docs.map((d) => ({
  meetingId: d.id,
  scopeId: d.id === 'b' ? 'q' : 'p',
  kind: 'project',
  confirmed: true,
  boundAt: '3',
}));
const catalog = ['p', 'q', 'client'].map((id) => ({
  id,
  name: 'private ' + id,
  kind: id === 'client' ? ('client' as const) : ('project' as const),
  status: 'active',
  workspace: 'w',
  createdAt: '1',
}));
const input = { workspace: 'w', docs, catalog, refs, deny: new Set<string>(), roots: new Set<string>() };
const people = docs.map((d) => ({ meeting: d.id, workspace: 'w', person: 'secret', at: '3' }));
const base: Layer = { name: 'base', rows: [] };
const seeds: Layer = {
  name: 'execution',
  rows: [
    { meeting: 'a', scope: 'p' },
    { meeting: 'b', scope: 'q' },
  ],
};
function run(patch: Partial<typeof input> = {}, members = people, layers = [base], first = true) {
  return buildCaseIndex({ ...input, ...patch }, members, [], new Map())(layers, first);
}
it('compares stage work inside multiple matching projects and only reports anonymous counts', () => {
  const r = run().history;
  expect(r.project.related).toMatchObject({ retrieved: 1, competing: 1 });
  expect(r.gated.project.hit).toBe(1);
  expect(r.fused.project.hit).toBe(1);
  expect(r.agreed.project.hit).toBe(1);
  expect(r.added.project.hit).toBe(1);
  expect(JSON.stringify(r)).not.toMatch(/private|secret|清单/);
});
it('quantifies the correct candidate lost to a hard relationship gate', () => {
  const r = run({}, people.slice(1)).history;
  expect(r.project.related.retrieved).toBe(0);
  expect(r.project.available.retrieved).toBe(1);
  expect(r.fused.project.hit).toBe(1);
  expect(r.gated.project.hit).toBe(0);
  expect(r.agreed.project.hit).toBe(0);
});
it('isolates target labels, transitive copies, foreign sources and simultaneous feedback', () => {
  for (const patch of [{ family: 'target' }, { text: docs[2].text }, { workspace: 'other' }, { when: '4' }]) {
    const r = run({ docs: docs.map((d) => (d.id === 'a' ? { ...d, ...patch } : d)) }).history;
    expect(r.project.available.retrieved).toBe(0);
  }
  for (const boundAt of ['4', '5', ''])
    expect(run({ refs: refs.map((t) => ({ ...t, boundAt })) }).history.fused.covered).toBe(0);
  const flipped = run({
    refs: refs.map((t) => (t.meetingId === 'target' ? { ...t, scopeId: 'q' } : t)),
  }).history;
  expect(flipped.fused.project.conflict).toBe(1);
});
it('keeps retrospective identities and late scope creation out of first pass', () => {
  const late = people.map((p) => ({ ...p, at: '4' }));
  expect(run({}, late).history.gated.covered).toBe(0);
  expect(run({}, late, [base], false).history.gated.covered).toBeGreaterThan(0);
  for (const change of [{ createdAt: '4' }, { workspace: 'other' }, { status: 'rejected' }]) {
    const r = run({ catalog: catalog.map((t) => (t.id === 'p' ? { ...t, ...change } : t)) });
    expect(r.history.project.available.retrieved).toBe(0);
  }
});
it('keeps feedback-free predictions separate and never recycles their output', () => {
  const r = run({ refs: refs.slice(2) }, people, [base, seeds]);
  expect(r.history.fused.covered).toBe(0);
  expect(r.intrinsic.fused.project.hit).toBe(1);
  expect(r.mixed.fused.project.hit).toBe(1);
  expect(run({}, people, [base]).intrinsic.fused.covered).toBe(0);
});
it('rejects vetoed winners, ambiguous donors and tied projects', () => {
  expect(run({ deny: new Set(['target:p']) }).history.fused.covered).toBe(0);
  const ambiguous = run({ refs: [...refs, { ...refs[0], scopeId: 'q' }] });
  expect(ambiguous.history.project.available.retrieved).toBe(0);
  const changed = docs.map((d) =>
    d.id === 'b' ? { ...d, text: 'b private ' + docs[0].nodes[0].quote, nodes: docs[0].nodes } : d,
  );
  expect(run({ docs: changed }).history.fused.covered).toBe(0);
});
it('uses existing placements only for measuring gains and excludes invented clusters from case identities', () => {
  const prior = { name: 'base', rows: [{ meeting: 'target', scope: 'q' }] };
  expect(run({}, people, [prior]).history.added.covered).toBe(0);
  expect(run({}, people, [prior]).history.combined.project.conflict).toBe(1);
  const novel: Layer = { name: 'execution', rows: [{ meeting: 'a', name: 'private', kind: 'project' }] };
  expect(run({}, people, [base, novel]).intrinsic.fused.covered).toBe(0);
});
it('keeps client predictions separate and unverifiable cases out of hits', () => {
  const client = refs.map((t) => ({ ...t, scopeId: 'client', kind: 'client' }));
  const r = run({ refs: [client[0]] });
  expect(r.history.fused.client.unknown).toBe(1);
  expect(r.history.fused.project.hit).toBe(0);
  expect(r.history.fused.verified).toBe(0);
});
it('repeats on disjoint competing families and does not manufacture support from duplicates', () => {
  const twins = docs
    .slice(0, 2)
    .map((d) => ({ ...d, id: 'other' + d.id, text: d.text + ' extra', family: 'other' + d.id }));
  const more = refs.slice(0, 2).map((t) => ({ ...t, meetingId: 'other' + t.meetingId }));
  const replicated = run({ docs: [...docs, ...twins], refs: [...refs, ...more] });
  expect(replicated.history.stable.project.hit).toBe(1);
  const copies = twins.map((d) => ({ ...d, family: d.id.slice(5) }));
  expect(run({ docs: [...docs, ...copies], refs: [...refs, ...more] }).history.stable.covered).toBe(0);
  expect(run().history.stable.covered).toBe(0);
});
it('combines direct business selections with independent case votes, vetoing contradictory projects', () => {
  const pick: Layer = { name: 'work', rows: [{ meeting: 'target', scope: 'p' }] };
  const opposed: Layer = { name: 'contrast', rows: [{ meeting: 'target', scope: 'q' }] };
  const both = run({}, people, [base, seeds, pick]);
  expect(both.history.businessGain.project.hit).toBe(1);
  expect(both.consensus.project.hit).toBe(1);
  expect(run({}, people, [base, seeds, pick, opposed]).history.businessGain.covered).toBe(0);
  expect(run({}, people, [base, pick]).consensus.covered).toBe(0);
});
it('checks local semantic windows independently from matching wording', () => {
  const windows = new Map([
    ['a', [[[1, 0]], [[1, 0]]]],
    ['b', [[[0, 1]], [[0, 1]]]],
    ['target', [[[0, 1]], [[0, 1]]]],
  ]);
  const r = buildCaseIndex(input, people, [], windows)([base], true).history;
  expect(r.semantic.project.conflict).toBe(1);
  expect(r.speech.project.hit).toBe(1);
  expect(r.support.project.hit).toBe(1);
});
it('counts a repeated match once across selective fill layers and preserves an earlier choice', () => {
  const pick: Layer = { name: 'work', rows: [{ meeting: 'target', scope: 'p' }] };
  const report = run({}, people, [base, seeds, pick]);
  expect(report.gains.confirmed.verified).toBe(1);
  expect(report.gains.cross.covered + report.gains.fallback.covered).toBe(0);
  expect(report.selective.covered).toBe(1);
  const fixed = run({}, people, [{ name: 'base', rows: [{ meeting: 'target', scope: 'q' }] }, seeds, pick]);
  expect(fixed.selective.risk).toBe(1);
  expect(Object.values(fixed.gains).every((t) => t.covered === 0)).toBe(true);
});
it('uses only grounded local organizations for the gated match when attendees are unknown', () => {
  const facts = docs.map((d) => ({
    workspaceId: 'w',
    meetingId: d.id,
    entityType: 'company',
    subject: 'private',
    subjectEntityId: 'organization',
    quote: 'private',
  }));
  const replay = (patch: Partial<(typeof facts)[number]>) =>
    buildCaseIndex(
      input,
      [],
      facts.map((t) => ({ ...t, ...patch })),
      new Map(),
    )([base], true);
  expect(replay({}).history.gated.verified).toBe(1);
  for (const patch of [{ workspaceId: 'other' }, { quote: 'private absent' }, { entityType: 'project' }])
    expect(replay(patch).history.gated.covered).toBe(0);
});
it('does not count ungrounded action or a mere name match as independent business confirmation', () => {
  const r = run({
    docs: docs.map((d) => ({ ...d, nodes: d.nodes.map((n) => ({ ...n, quote: 'absent' })) })),
  });
  expect(r.history.agreed.covered).toBe(0);
  expect(r.history.gated.covered).toBe(0);
});
