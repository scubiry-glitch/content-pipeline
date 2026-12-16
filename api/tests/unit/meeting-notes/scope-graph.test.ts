import { it, expect } from 'vitest';
import { graphReport, representatives } from '../../../scripts/knowledge/meeting-graph.js';
import type { Layer } from '../../../scripts/knowledge/meeting-stack.js';
const docs = ['a', 'b', 'c', 'd'].map((id, i) => ({ workspace: 'w', id, family: id, when: String(i + 2) }));
const catalog = ['p', 'q', 'client'].map((id) => ({
  workspace: 'w',
  id,
  name: 'secret' + id,
  status: 'active',
  createdAt: '1',
  kind: id === 'client' ? ('client' as const) : ('project' as const),
}));
const refs = docs.map((d) => ({ meetingId: d.id, scopeId: 'p', kind: 'project' }));
const input = { workspace: 'w', catalog, refs, docs, deny: new Set<string>(), roots: new Set<string>() };
const base: Layer = { name: 'base', rows: [{ meeting: 'a', scope: 'p' }] };
const line = [
  ['b', 'a'],
  ['c', 'b'],
  ['d', 'c'],
];

const run = (patch: Partial<typeof input> = {}, links = line, layers = [base], first = true) =>
  graphReport(
    { ...input, ...patch },
    layers,
    first,
    (a, b) => (links.some(([x, y]) => a === x && b === y) ? 1 : 0),
    [1, 2],
  );
it('propagates across independent meetings, separating direct and multi-hop gains from baseline', () => {
  const r = run();
  expect(r.direct.verified).toBe(1);
  expect(r.multi.verified).toBe(3);
  expect(r.combined.covered).toBe(4);
  expect(r.strict.covered).toBe(0);
  expect(r.active).toEqual([]);
  expect(JSON.stringify(r)).not.toContain('secret');
});
it('never backdates a future source, a simultaneous source or a late directory', () => {
  const reversed = line.map(([a, b]) => [b, a]);
  const late: Layer = { ...base, rows: [{ meeting: 'd', scope: 'p' }] };
  expect(run({}, reversed, [late]).multi.covered).toBe(0);
  expect(run({}, reversed, [late], false).multi.covered).toBe(3);
  expect(run({ docs: docs.map((d) => ({ ...d, when: '2' })) }).multi.covered).toBe(0);
  expect(run({ catalog: catalog.map((s) => ({ ...s, createdAt: '2' })) }).multi.covered).toBe(0);
});
it('blocks foreign, muted and same-family sources including a return through another node', () => {
  expect(
    run({ docs: docs.map((d) => (d.id === 'a' ? { ...d, workspace: 'other' } : d)) }).multi.covered,
  ).toBe(0);
  expect(run({ catalog: catalog.map((s) => ({ ...s, status: 'hidden' })) }).multi.covered).toBe(0);
  expect(run({ docs: docs.map((d) => ({ ...d, family: 'a' })) }).multi.covered).toBe(0);
  expect(run({ deny: new Set(['b:p']) }).multi.covered).toBe(0);
  const cycle = run({}, [...line, ['a', 'b']], [{ name: 'execution', rows: base.rows }], false);
  expect(cycle.multi.covered).toBe(3);
  expect(cycle.strict.covered).toBe(0);
});
it('a diamond cannot turn one source into two independent endorsements', () => {
  const diamond = [
    ['b', 'a'],
    ['c', 'a'],
    ['d', 'b'],
    ['d', 'c'],
  ];
  expect(run({}, diamond).strict.covered).toBe(0);
  const seed: Layer = { name: 'execution', rows: [{ meeting: 'b', scope: 'p' }] };
  expect(run({}, diamond, [base, seed]).strict.covered).toBeGreaterThan(0);
});
it('abstains on competing labels instead of promoting the runner-up after a veto', () => {
  const other: Layer = { name: 'execution', rows: [{ meeting: 'b', scope: 'q' }] };
  expect(
    run(
      {},
      [
        ['c', 'b'],
        ['c', 'a'],
      ],
      [base, other],
    ).multi.covered,
  ).toBe(0);
  expect(
    run(
      { deny: new Set(['c:p']) },
      [
        ['c', 'a'],
        ['c', 'b'],
      ],
      [base, other],
    ).multi.covered,
  ).toBe(0);
});
it('selects non-redundant representatives by additional reach without reading labels', () => {
  const reach = new Map([
    [
      'a',
      new Map([
        ['x', 1],
        ['y', 1],
      ]),
    ],
    [
      'b',
      new Map([
        ['x', 1],
        ['y', 0.8],
      ]),
    ],
    ['c', new Map([['z', 0.8]])],
  ]);
  expect(representatives(reach, new Set(['x', 'y', 'z']), 2)).toEqual(['a', 'c']);
});
it('costs unavailable answers, excludes requested copies from both paired arms and reports anonymous totals', () => {
  const empty: Layer = { name: 'base', rows: [] };
  const links = [
    ['b', 'a'],
    ['c', 'a'],
    ['d', 'a'],
  ];
  const r = run({}, links, [empty], false);
  const one = r.active[0];
  expect(one).toMatchObject({ asked: 1, answered: 1, excluded: 1 });
  expect(one.before.covered).toBe(0);
  expect(one.after.verified).toBe(3);
  const missing = run({ refs: refs.slice(1) }, links, [empty], false).active[0];
  expect(missing).toMatchObject({ asked: 1, answered: 0 });
  expect(missing.after.covered).toBe(0);
  const twin = run(
    { docs: docs.map((d) => (d.id === 'd' ? { ...d, family: 'a' } : d)) },
    links,
    [empty],
    false,
  );
  expect(twin.active[0].excluded).toBe(2);
  expect(twin.active[0].after.covered).toBe(2);
});
it('a changed held-out reference only changes grading, and clients are scored separately', () => {
  const layers: Layer[] = [{ name: 'base', rows: [] }];
  const client = refs.map((r) => ({ ...r, kind: 'client', scopeId: 'client' }));
  const links = [
    ['b', 'a'],
    ['c', 'a'],
    ['d', 'a'],
  ];
  const r = run({ refs: client.slice(0, 2) }, links, layers, false).active[0];
  expect(r.after.client).toMatchObject({ hit: 1, unknown: 2 });
  expect(r.after.project.hit).toBe(0);
  expect(
    run({ refs: [{ ...refs[0], scopeId: 'q' }, ...refs.slice(1)] }, links, layers, false).active[0].after
      .risk,
  ).toBe(3);
});
it('transfers only same-kind, same-prediction corrections from an independent source and respects time and veto', () => {
  const other = refs.map((r, i) => ({ ...r, scopeId: 'q', boundAt: i ? '8' : '3' }));
  const r = run({ refs: other });
  expect(r.direct.risk).toBe(1);
  expect(r.correction.changed.verified).toBe(2);
  expect(r.correction.previous.risk).toBe(2);
  expect(r.correction.robust.verified).toBe(0);
  expect(run({ refs: other, deny: new Set(['c:q']) }).correction.changed.covered).toBe(0);
  expect(
    run({ refs: other.map((r) => ({ ...r, scopeId: 'client', kind: 'client' })) }).correction.changed.covered,
  ).toBe(0);
  expect(run({ refs: other.map((r) => ({ ...r, boundAt: '5' })) }).correction.changed.covered).toBe(0);
});
it('never learns a correction from the held-out answer, supports competing examples and separates two-source checks', () => {
  const answers = refs.map((r) => ({ ...r, scopeId: 'q' }));
  const altered = answers.map((r) => (r.meetingId === 'd' ? { ...r, scopeId: 'p' } : r));
  const r = run({ refs: answers }, line, [base], false);
  expect(r.correction.robust.verified).toBe(2);
  expect(run({ refs: altered }, line, [base], false).correction.changed.risk).toBe(1);
  expect(run({ refs: answers.slice(3) }, line, [base], false).correction.changed.covered).toBe(0);
});
it('holds the same families out in representative and random controls for every budget', () => {
  const dense = docs.flatMap((a) => docs.filter((b) => a !== b).map((b) => [a.id, b.id]));
  const report = run({}, dense, [{ name: 'base', rows: [] }], false);
  expect(report.controls[0].size).toBe(2);
  for (const control of report.controls) {
    for (const r of control.random) {
      expect(r.asked).toBe(control.guided.asked);
      expect(r.excluded).toBe(0);
      expect(r.before).toEqual(control.guided.before);
    }
  }
});
