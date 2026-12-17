import { it, expect } from 'vitest';
import { auditLabels } from '../../../scripts/knowledge/meeting-label-quality.js';
type Input = Parameters<typeof auditLabels>[0];
const doc = (id: string, when = '2') => ({ id, workspace: 'w', when, family: id });
const docs = [...Array.from({ length: 9 }, (_, i) => doc('s' + i)), doc('target', '5')];
const catalog: Input['catalog'] = ['A', 'B', 'C', 'D'].map((id) => ({
  id,
  workspace: 'w',
  kind: id < 'C' ? 'project' : 'client',
  name: 'secret' + id,
  createdAt: '1',
  status: 'active',
}));
const ref = (meetingId: string, scopeId = 'A', boundAt = '3') => ({
  meetingId,
  scopeId,
  boundAt,
  kind: scopeId < 'C' ? 'project' : 'client',
});
const refs = docs.map((d) => ref(d.id));
const correction = { workspace: 'w', meeting: 'target', kind: 'project', before: 'B', after: 'A', at: '6' };
const run = (
  patch: Partial<Input> = {},
  first = true,
  records = [correction],
  weight = (t: string, s: string) => (s === 'target' ? 0 : 1 - Number(s[1]) / 10),
) =>
  auditLabels(
    { workspace: 'w', docs, catalog, refs, roots: new Set(), deny: new Set(), ...patch },
    [
      { name: 'base', rows: [] },
      { name: 'execution', rows: [{ meeting: 'target', scope: 'B' }] },
    ],
    first,
    weight,
    records,
  );

it('learns support within other families and keeps exact scoring for both arms', () => {
  const r = run();
  for (const arm of [r.vote, r.bayes, r.agree]) {
    expect(arm.gain).toMatchObject({ covered: 1, verified: 1, project: { hit: 1 } });
    expect(arm.total.covered).toBe(1);
  }
  expect(r.project.vote).toMatchObject({ after: 1, before: 0 });
  expect(JSON.stringify(r)).not.toMatch(/secret|target|s0/);
});
it('preserves the original denominator and reports missing labels separately', () => {
  const r = run({ refs: refs.slice(0, -1) });
  expect(r.bayes.gain).toMatchObject({ covered: 1, verified: 0, unknown: 1 });
  expect(r.project.vote.after).toBe(0);
});
it('never learns from the held-out family, including a second version', () => {
  const copy = docs.map((d) => ({ ...d, family: 'same' }));
  expect(run({ docs: copy }, false).vote.total.covered).toBe(0);
  expect(run({ docs: copy }, false).project.vote.unavailable).toBe(1);
});
it('counts each donor family once and drops disputed project labels', () => {
  expect(
    run({ docs: docs.map((d) => (d.id === 'target' ? d : { ...d, family: 'one' })) }).vote.total.covered,
  ).toBe(0);
  expect(run({ refs: refs.flatMap((r) => [r, ref(r.meetingId, 'B')]) }).vote.total.covered).toBe(0);
});
it('first pass excludes late meetings, directory and binding timestamps', () => {
  for (const patch of [
    { docs: docs.map((d) => ({ ...d, when: '5' })) },
    { catalog: catalog.map((s) => ({ ...s, createdAt: '5' })) },
    { refs: docs.map((d) => ref(d.id, 'A', '5')) },
  ]) {
    expect(run(patch).vote.total.covered).toBe(0);
    expect(run(patch, false).bayes.total.verified).toBeGreaterThan(0);
  }
});
it('excludes foreign meetings, scopes and controls', () => {
  expect(
    run({ docs: docs.map((d) => (d.id === 'target' ? d : { ...d, workspace: 'x' })) }, false).vote.total
      .covered,
  ).toBe(0);
  expect(run({ catalog: catalog.map((s) => ({ ...s, workspace: 'x' })) }).vote.total.covered).toBe(0);
  expect(run({}, true, [{ ...correction, workspace: 'x' }]).project.vote.after).toBe(0);
});
it('blinds the comparison to the target veto while vetoing any actual proposal', () => {
  const refs = docs.map((d) => ref(d.id, d.id === 'target' ? 'A' : 'B'));
  const r = run({ refs, deny: new Set(['target:B']) });
  expect(r.project.vote.before).toBe(1);
  expect(r.project.bayes.before).toBe(1);
  expect(r.vote.total.covered).toBe(0);
  expect(r.bayes.total.covered).toBe(0);
});
it('never replaces a vetoed winner with a weaker choice or trains on vetoed labels', () => {
  expect(run({ deny: new Set(refs.slice(0, -1).map((r) => r.meetingId + ':A')) }).vote.total.covered).toBe(0);
});
it('treats a multi-client meeting as a set and never promotes an unreferenced extra to verified', () => {
  const refs = docs.flatMap((d) => (d.id === 'target' ? [ref(d.id, 'C')] : [ref(d.id, 'C'), ref(d.id, 'D')]));
  expect(run({ refs }).agree.gain).toMatchObject({ covered: 1, risk: 1, client: { hit: 1, conflict: 1 } });
});
it('retains hierarchy disagreements under their exact labels and handles cycles', () => {
  const tree = catalog.map((s) => ({ ...s, parentId: s.id === 'B' ? 'A' : null }));
  expect(run({ catalog: tree }).project.conflicts.narrower).toBe(1);
  expect(
    run({ catalog: tree.map((s) => ({ ...s, parentId: s.id === 'A' ? 'B' : s.parentId })) }).project.conflicts
      .unrelated,
  ).toBe(1);
});
it('abstains on an unresolved neighborhood boundary or no evidence', () => {
  for (const weight of [() => 1, () => 0]) expect(run({}, true, [], weight).vote.total.covered).toBe(0);
});
it('can overturn a local majority when that count predicts a different project in other meetings', () => {
  const refs = docs.map((d, i) => ref(d.id, i < 4 ? 'A' : 'B'));
  const r = run({ refs });
  expect(r.vote.gain.project.conflict).toBe(1);
  expect(r.bayes.gain.project.hit).toBe(1);
  expect(r.agree.gain.covered).toBe(0);
});
it('rejects controls with a missing or inconsistent outcome and separates later directory availability', () => {
  const tree = catalog.map((s) => (s.id === 'B' ? { ...s, createdAt: '6' } : s));
  expect(run({ catalog: tree }).project.vote.unavailable).toBe(1);
  expect(run({ catalog: tree }, false).project.vote.after).toBe(1);
  const invalid = run({}, true, [
    { ...correction, after: 'B' },
    { ...correction, before: 'A' },
  ]);
  expect(Object.values(invalid.project.vote).every((value) => value === 0)).toBe(true);
});
it('does not spend a second vote on a repeated version or a family with contradictory project bindings', () => {
  const rows = docs.map((d) => ({ ...d, family: d.id === 'target' ? d.id : d.id === 's0' ? 'one' : 'two' }));
  const labels = docs.map((d) => ref(d.id, d.id === 's2' ? 'B' : 'A'));
  expect(run({ docs: rows, refs: labels }).vote.gain.covered).toBe(0);
  expect(run({ docs: rows }).vote.gain.verified).toBe(1);
  expect(run({ docs: rows }).bayes.gain.covered).toBe(0);
});
it('discounts an omnipresent label and retains an unusually concentrated minority', () => {
  const donors = Array.from({ length: 40 }, (_, i) => doc('s' + i));
  const refs = donors.map((d, i) => ref(d.id, i < 3 ? 'A' : 'B'));
  const r = run(
    { docs: [...donors, doc('target', '5')], refs: [...refs, ref('target')] },
    true,
    [correction],
    (_t, s) => (s === 'target' ? 0 : 1 / (1 + Number(s.slice(1)))),
  );
  expect(r.vote.gain.project.conflict).toBe(1);
  expect(r.enriched.gain.project.hit).toBe(1);
  expect(r.project.enriched.after).toBe(1);
  expect(run().enriched.gain.covered).toBe(0);
});
it('rejects enrichment from a single rare example, even in a large donor pool', () => {
  const donors = Array.from({ length: 160 }, (_, i) => doc('s' + i));
  const refs = donors.map((d, i) => ref(d.id, i === 0 ? 'A' : 'B'));
  const r = run({ docs: [...donors, doc('target', '5')], refs }, true, [], (_t, s) =>
    s === 'target' ? 0 : 1 / (1 + Number(s.slice(1))),
  );
  expect(r.enriched.total.covered).toBe(0);
});
