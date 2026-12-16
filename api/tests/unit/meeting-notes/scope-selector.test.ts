import { expect, it } from 'vitest';
import { selectorReport } from '../../../scripts/knowledge/meeting-selector.js';
const docs = Array.from({ length: 16 }, (_, i) => ({
  id: 'meeting' + i,
  text: 'private transcript ' + i,
  workspace: 'w',
  when: i === 15 ? '4' : '2',
  family: 'f' + i,
}));
const catalog = ['p', 'q', 'org'].map((id) => ({
  id,
  kind: id === 'org' ? ('client' as const) : ('project' as const),
  workspace: 'w',
  status: 'active',
  name: 'private' + id,
  createdAt: '1',
}));
const refs = docs
  .slice(0, 15)
  .map((d) => ({ meetingId: d.id, scopeId: 'p', confirmed: true, boundAt: '3', kind: 'project' }));
const input = { workspace: 'w', docs, catalog, refs, deny: new Set<string>(), roots: new Set<string>() };
const layer = (name: string, scope: string) => ({ name, rows: docs.map((d) => ({ meeting: d.id, scope })) });
const layers = [{ name: 'base', rows: [] }, layer('actions', 'p'), layer('speech', 'q')];
const run = (
  patch: Partial<typeof input> = {},
  first = true,
  methods: Parameters<typeof selectorReport>[1] = layers,
) => selectorReport({ ...input, ...patch }, methods, 2, first);
it('learns across methods from other families and abstains without prior feedback', () => {
  const report = run();
  expect(report.operator.trained).toBe(1);
  expect(report.operator.top).toMatchObject({ covered: 1, unknown: 1, verified: 0 });
  expect(report.operator.strict.covered).toBe(1);
  expect(run({}, false).operator.top).toMatchObject({ covered: 16, verified: 15, risk: 0, unknown: 1 });
  expect(JSON.stringify(report)).not.toMatch(/private|meeting15/);
});
it('never learns from a target label, a duplicate transcript, or another version of the same meeting', () => {
  const last = docs.at(-1)!;
  for (const patch of [{ family: last.family }, { text: last.text }, { workspace: 'other' }, { when: '4' }]) {
    const altered = docs.map((d) => (d === last ? d : { ...d, ...patch }));
    expect(run({ docs: altered }).operator.trained).toBe(0);
  }
  const extra = { ...refs[0], meetingId: last.id, scopeId: 'q', boundAt: '1' };
  expect(run({ refs: [...refs, extra] }, false).operator.top.risk).toBe(1);
});
it('separates operator and recorded histories, ignores missing or simultaneous feedback on arrival', () => {
  const unconfirmed = run({ refs: refs.map((t) => ({ ...t, confirmed: false })) });
  expect(unconfirmed.operator.trained).toBe(0);
  expect(unconfirmed.recorded.trained).toBe(1);
  for (const boundAt of ['', '4', '5'])
    expect(run({ refs: refs.map((t) => ({ ...t, boundAt })) }).recorded.trained).toBe(0);
});
it('does not treat missing references, votes duplicated in one layer, or a single repeated family as independent supervision', () => {
  expect(run({ refs: [] }, false).recorded.trained).toBe(0);
  expect(run({ docs: docs.map((d) => ({ ...d, family: 'same' })) }, false).recorded.trained).toBe(0);
  const oneVote = layer('actions', 'p');
  expect(
    run({}, true, [layers[0], { ...oneVote, rows: oneVote.rows.concat(oneVote.rows) }, layers[2]]).operator,
  ).toEqual(run().operator);
  expect(run({}, true, [...layers.slice(0, 2), layer('client', 'org')]).operator.trained).toBe(0);
});
it('splits the project ceiling into absent reference, unavailable, missed and retrieved without feeding the answer back', () => {
  expect(run().ceiling.project).toEqual({ unreferenced: 1, unavailable: 0, missed: 0, retrieved: 15 });
  const late = catalog.map((s) => (s.id === 'p' ? { ...s, createdAt: '4' } : s));
  expect(run({ catalog: late }).ceiling.project.unavailable).toBe(15);
  expect(run({ catalog: late }, false).ceiling.project.retrieved).toBe(15);
  expect(run({}, true, [layers[0], layers[2]]).ceiling.project.missed).toBe(15);
  for (const patch of [{ status: 'hidden' }, { workspace: 'other' }]) {
    expect(
      run({ catalog: catalog.map((s) => (s.id === 'p' ? { ...s, ...patch } : s)) }).ceiling.any.unreferenced,
    ).toBe(16);
  }
  expect(run({ deny: new Set(refs.map((t) => t.meetingId + ':p')) }).ceiling.any.unreferenced).toBe(16);
});
it('preserves earlier choices and separates gains from the baseline and multi-method agreement', () => {
  const report = run({}, false, [layer('base', 'q'), ...layers.slice(1)]);
  expect(report.operator.medium.verified).toBe(15);
  expect(report.operator.added.covered).toBe(0);
  expect(report.operator.combined.risk).toBe(15);
  expect(run({}, false).operator.added.verified).toBe(15);
});
it('does not decide a symmetric tie and excludes competing projects within a layer', () => {
  const tied = refs.slice(0, 14).map((t, i) => ({ ...t, scopeId: i % 2 ? 'q' : 'p' }));
  expect(run({ refs: tied }).operator.top.covered).toBe(0);
  expect(
    run({}, true, [layers[0], { name: 'mixed', rows: [...layers[1].rows, ...layers[2].rows] }]).ceiling.any
      .missed,
  ).toBe(15);
});
