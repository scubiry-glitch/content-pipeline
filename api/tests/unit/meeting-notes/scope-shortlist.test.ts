import { buildCaseIndex } from '../../../scripts/knowledge/meeting-fusion.js';
import { earlyLinks } from '../../../scripts/knowledge/meeting-early-links.js';
import { expect, it } from 'vitest';
import { shortlistReport, type Streams } from '../../../scripts/knowledge/meeting-shortlist.js';
import { nominate } from '../../../scripts/knowledge/meeting-three-pass.js';
type Input = Parameters<typeof shortlistReport>[0];
const doc = (id: string, when = '2') => ({ id, workspace: 'w', when, family: id });
const target = doc('private', '5');
const catalog: Input['catalog'] = Array.from({ length: 8 }, (_, i) => ({
  id: 's' + i,
  kind: i < 6 ? 'project' : 'client',
  workspace: 'w',
  status: 'active',
  name: 'hidden' + i,
  createdAt: '1',
}));
const ref = (meetingId = 'private', scopeId = 's1', boundAt = '3') => ({
  meetingId,
  scopeId,
  kind: scopeId < 's6' ? 'project' : 'client',
  boundAt,
});
const row = (id: string, n: number) => ({ id, score: n, similarity: n });
const lanes = (n = 6) => [[], [], Array.from({ length: n }, (_, i) => row('s' + i, 1 - i / 10))];
const change = { workspace: 'w', meeting: 'private', before: 's0', after: 's1', kind: 'project', at: '7' };
const run = (
  patch: Partial<Input> = {},
  first = true,
  streams: Streams = new Map([['private', lanes()]]),
  records = [change],
) =>
  shortlistReport(
    {
      workspace: 'w',
      docs: [target],
      catalog,
      refs: [ref()],
      deny: new Set(),
      roots: new Set(),
      ...patch,
    },
    [],
    first,
    () => 1,
    records,
    streams,
  );
it('separates list recall, first choice, missing labels and anonymous output', () => {
  const r = run({ docs: [target, doc('unbound')] });
  expect(r.project).toMatchObject({
    referenced: 1,
    eligible: 1,
    wide: 1,
    directory: { one: 0, five: 1 },
    combined: { one: 0, five: 1 },
  });
  expect(r.any).toMatchObject({ referenced: 1, eligible: 1, five: 1 });
  expect(r.trial.project).toMatchObject({ hit: 0, conflict: 1 });
  expect(JSON.stringify(r)).not.toMatch(/private|hidden|unbound/);
});
it('counts late directory as unreachable at arrival, without changing the denominator', () => {
  const patch = { catalog: catalog.map((x) => (x.id === 's1' ? { ...x, createdAt: '5' } : x)) };
  expect(run(patch).project).toMatchObject({ referenced: 1, eligible: 0, combined: { five: 0 } });
  expect(run(patch, false).project.eligible).toBe(1);
});
it('does not count a six-way tie or silently truncate the tie at fifth place', () => {
  const streams: Streams = new Map([['private', [[], [], catalog.slice(0, 6).map((s) => row(s.id, 1))]]]);
  expect(run({}, true, streams).project.combined).toEqual({ one: 0, five: 0 });
  expect(run({}, true, streams).trial.covered).toBe(0);
});
it('scores an explicit replacement before applying a veto and does not promote the runner-up', () => {
  const r = run({ deny: new Set(['private:s0']) });
  expect(r.project.corrected).toMatchObject({ cases: 1, top: 0, five: 1, both: 1, won: 0, lost: 1 });
  expect(r.trial.covered).toBe(0);
  expect(run({}, true, undefined, [{ ...change, workspace: 'x' }]).project.corrected.cases).toBe(0);
});
it('keeps siblings and exact copies out of retrieval and training', () => {
  const docs = Array.from({ length: 30 }, (_, i) => ({ ...doc(String(i)), family: 'private' }));
  const r = run({ docs: [...docs, target], refs: [...docs.map((d) => ref(d.id)), ref()] }, false);
  expect(r.project.history.five).toBe(0);
  expect(r.project.trained).toBe(0);
});
it('ignores missing timestamps, simultaneous binding and future sources on first pass', () => {
  const docs = Array.from({ length: 30 }, (_, i) => doc(String(i)));
  const refs = [...docs.map((d, i) => ref(d.id, 's1', i % 2 ? '' : '5')), ref()];
  expect(run({ docs: [target, ...docs], refs }).project.history.five).toBe(0);
  expect(
    run({
      docs: [target, ...docs.map((d) => ({ ...d, when: '5' }))],
      refs: [ref(), ...docs.map((d) => ref(d.id))],
    }).project.history.five,
  ).toBe(0);
  expect(run({ docs: [target, ...docs], refs }, false).project.history.five).toBeGreaterThan(0);
});
it('excludes foreign labels and foreign meetings, including corrections', () => {
  expect(run({ catalog: catalog.map((s) => ({ ...s, workspace: 'other' })) }).trial.covered).toBe(0);
  expect(run({ docs: [{ ...target, workspace: 'other' }] }).any.referenced).toBe(0);
});
it('counts multiple clients and both axes at most once per meeting in recall', () => {
  const labels = [ref(), ref('private', 's6'), ref('private', 's7')];
  const streams: Streams = new Map([['private', [[], [], [row('s1', 1), row('s6', 1), row('s7', 0.6)]]]]);
  const r = run({ refs: labels }, true, streams);
  expect(r.client.combined).toEqual({ one: 1, five: 1 });
  expect(r.any).toMatchObject({ referenced: 1, one: 1, five: 1 });
  expect(r.trial).toMatchObject({ covered: 1, verified: 1 });
});
it('learns a contrast from other meetings without using the identity as a feature', () => {
  const docs = [...Array.from({ length: 32 }, (_, i) => doc('a' + i)), target];
  const refs = docs.map((d) => ref(d.id));
  const streams: Streams = new Map(docs.map((d) => [d.id, lanes()]));
  const r = run({ docs, refs }, false, streams);
  expect(r.project.trained).toBe(docs.length);
  expect(r.project.ranked.one).toBe(docs.length);
  expect(r.project.corrected).toMatchObject({ top: 1, won: 1, swapped: 1 });
});
it('keeps a blind stream before target vetoes without changing existing nominations', async () => {
  const d = { ...target, title: 'secret', text: 'secret', goals: [], nodes: [], links: new Set<string>() };
  const r = await nominate('w', [d], catalog.slice(0, 1), new Set(['private:s0']), [], async (xs) =>
    xs.map(() => [[1]]),
  );
  expect(r.decisions[0].project.catalogRaw).toEqual([]);
  expect(r.blind.get(d.id)?.[0][0]?.id).toBe('s0');
});
it('compares the two axes using held-out evidence and commits only one choice per meeting', () => {
  const docs = [...Array.from({ length: 40 }, (_, i) => doc('d' + i)), target];
  const refs = docs.flatMap((d) => [ref(d.id), ref(d.id, 's6')]);
  const streams: Streams = new Map(
    docs.map((d) => [d.id, [[], [], [...lanes()[2], row('s6', 1), row('s7', 0.8)]]]),
  );
  const r = run({ docs, refs }, false, streams);
  const s = r.select.all;
  expect(s.covered).toBeGreaterThan(0);
  expect(s.verified).toBe(s.covered);
  expect(s.project.hit + s.client.hit).toBe(s.covered);
  expect(r.select.gain.covered).toBeLessThanOrEqual(s.covered);
});
it('does not score a family on its own decisions, backdate training labels, or promote a fallback after veto', () => {
  const docs = [...Array.from({ length: 30 }, (_, i) => doc('f' + i)), target];
  const refs = docs.map((d) => ref(d.id, 's1', '6'));
  const streams: Streams = new Map(docs.map((d) => [d.id, lanes()]));
  expect(run({ docs, refs }, true, streams).select.all.covered).toBe(0);
  expect(run({ docs, refs }, false, streams).select.all.verified).toBe(docs.length);
  expect(run({ docs, refs, deny: new Set(['private:s1']) }, false, streams).select.all.covered).toBe(
    docs.length - 1,
  );
});
it('averages the swap control over distinct other families within the held out fold', () => {
  const docs = [...Array.from({ length: 80 }, (_, i) => doc('x' + i)), target];
  const streams: Streams = new Map(docs.map((d, i) => [d.id, [[], [], [row(i % 2 ? 's1' : 's0', 1)]]]));
  const r = run({ docs }, false, streams);
  expect(r.project.corrected.swapped).toBeGreaterThan(0);
  expect(r.project.corrected.swapped).toBeLessThan(1);
  expect(r.project.corrected.control).toBe(1);
});
const earlyDocs = [doc('a', '1'), doc('b', '2'), doc('c', '3')];
const lateCatalog = catalog.map((s) => ({ ...s, createdAt: '7' }));
const early = (patch: Partial<Input> = {}, weight = (a: string, b: string) => (b === 'a' ? 1 : 2)) =>
  earlyLinks(
    {
      workspace: 'w',
      docs: earlyDocs,
      catalog: lateCatalog,
      refs: earlyDocs.map((d) => ref(d.id)),
      roots: new Set(),
      deny: new Set(),
      ...patch,
    },
    weight,
  );
it('reconstructs an unnamed three-meeting chain before the directory existed', () => {
  const r = early();
  expect(r.any).toMatchObject({
    late: 3,
    prior: 2,
    repeated: 1,
    recent: 2,
    one: 2,
    five: 2,
    chain: { offered: 1, shared: 1, different: 0, unknown: 0 },
  });
  expect(r.project.late).toBe(3);
  expect(r.client.late).toBe(0);
  expect(JSON.stringify(r)).not.toContain('hidden');
});
it('does not select an earlier meeting by whether it has a known reference', () => {
  const r = early({ refs: [ref('a'), ref('c')] });
  expect(r.any).toMatchObject({ late: 2, prior: 1, one: 0, five: 1, chain: { offered: 1, unknown: 1 } });
});
it('requires the same exact label across all three meetings and keeps intersections separate by kind', () => {
  const r = early({ refs: [ref('a'), ref('b'), ref('c', 's0'), ref('c', 's6'), ref('b', 's6')] });
  expect(r.any.chain).toMatchObject({ shared: 0, different: 1 });
  expect(r.client.chain.unknown).toBe(1);
});
it('never links simultaneous, foreign or same-family sources or a boundary tie', () => {
  for (const docs of [
    earlyDocs.map((d) => ({ ...d, when: '1' })),
    earlyDocs.map((d) => ({ ...d, family: 'f' })),
    earlyDocs.map((d) => ({ ...d, workspace: d.id === 'c' ? 'w' : 'x' })),
  ])
    expect(early({ docs }).any.prior).toBe(0);
  expect(early({}, () => 1).any.chain.offered).toBe(0);
  expect(early({ catalog: catalog.map((s) => ({ ...s, createdAt: '0' })) }).any.late).toBe(0);
});
it('isolates duplicate content even with different version keys in the integrated replay', () => {
  const docs = earlyDocs.map((d, i) => ({
    ...d,
    text: i === 1 ? 'same   content' : 'same content',
    nodes: [],
  }));
  const replay = buildCaseIndex(
    {
      workspace: 'w',
      docs,
      catalog: lateCatalog,
      refs: docs.map((d) => ref(d.id)),
      deny: new Set(),
      roots: new Set(),
    },
    [],
    [],
    new Map(),
  );
  expect(replay([], true).early?.any).toMatchObject({ late: 3, prior: 0, one: 0 });
  expect(replay([], false).shortlist.project.history).toEqual({ one: 0, five: 0 });
});
it('does not promote a conflicting multi-version donor into the shortlist', () => {
  const groups = Array.from({ length: 12 }, (_, i) => 'donor' + i);
  const docs = [...groups.flatMap((g) => [doc(g), { ...doc(g + 'v'), family: g }]), target];
  const refs = docs.map((d) => ref(d.id, d.id.endsWith('v') ? 's0' : 's1'));
  // At arrival only the target can use the earlier, mutually simultaneous donor versions.
  expect(run({ docs, refs }, true).project.history.five).toBe(0);
  expect(run({ docs, refs: docs.map((d) => ref(d.id)) }, true).project.history.five).toBe(1);
});
