import { expect, it } from 'vitest';
import { stackReport } from '../../../scripts/knowledge/meeting-stack.js';
import { arrivalCatalog } from '../../../scripts/knowledge/meeting-arrival.js';
const docs = ['a', 'b', 'c', 'd'].map((id, i) => ({
  workspace: 'w',
  id,
  when: '2',
  family: i === 3 ? 'c' : id,
}));
const catalog = ['p', 'q', 'org'].map((id) => ({
  id,
  name: 'private' + id,
  kind: id === 'org' ? ('client' as const) : ('project' as const),
  status: 'active',
  createdAt: '1',
  workspace: 'w',
}));
const proposal = (meeting: string, scope: string) => ({ meeting, scope });
const refs = docs.slice(0, 3).map((d) => ({ meetingId: d.id, scopeId: 'p', kind: 'project' }));
const input = { workspace: 'w', docs, catalog, refs, deny: new Set<string>(), roots: new Set(['a', 'd']) };
type Layers = Parameters<typeof stackReport>[1];
const run = (layers: Layers, patch: Partial<typeof input> = {}, first = true) =>
  stackReport({ ...input, ...patch }, layers, first);
it('reports independent reach, overlap, incremental coverage, reference quality and distinct families', () => {
  const r = run([
    { name: 'base', rows: [proposal('a', 'p'), proposal('b', 'p')] },
    {
      name: 'work',
      rows: [proposal('b', 'p'), proposal('b', 'p'), proposal('c', 'q'), proposal('d', 'org')],
    },
  ]);
  expect(r.layers[1]).toMatchObject({ standalone: 3, overlap: 1, added: 2, covered: 4, risk: 1, unknown: 1 });
  expect(r.total).toMatchObject({ families: 3, covered: 4, roots: 2, verified: 2, risk: 1, unknown: 1 });
  expect(r.total.project).toMatchObject({ hit: 2, conflict: 1, unknown: 0 });
  expect(JSON.stringify(r)).not.toContain('private');
});
it('never replaces earlier choices with a guess and disallows competing projects within a layer', () => {
  const r = run([
    { name: 'base', rows: [proposal('a', 'p')] },
    {
      name: 'work',
      rows: [proposal('a', 'q'), proposal('b', 'p'), proposal('b', 'q'), proposal('b', 'org')],
    },
  ]);
  expect(r.layers[1]).toMatchObject({ disagree: 1, competing: 1, added: 1 });
  expect(r.total.project.hit).toBe(1);
  expect(r.total.project.conflict).toBe(0);
  expect(r.total.client.unknown).toBe(1);
});
it('filters simultaneous, later, missing-time, foreign and inactive catalog records and excludes vetoed links', () => {
  const layer = [{ name: 'base', rows: [proposal('a', 'p'), proposal('b', 'q'), proposal('c', 'org')] }];
  for (const change of [
    { createdAt: '2' },
    { createdAt: '3' },
    { createdAt: '' },
    { workspace: 'foreign' },
    { status: 'closed' },
  ])
    expect(run(layer, { catalog: catalog.map((t) => ({ ...t, ...change })) }).total.covered).toBe(0);
  expect(run(layer, { catalog: catalog.map((t) => ({ ...t, createdAt: '3' })) }, false).total.covered).toBe(
    3,
  );
  expect(run(layer, { deny: new Set(['a:p', 'c:org']) }).total.covered).toBe(1);
  expect(run(layer, { docs: docs.map((d) => ({ ...d, workspace: 'x' })) }).total.covered).toBe(0);
});
it('keeps new groups separate from existing project successes and never bypasses an exclusion with an alias', () => {
  const layer = [
    {
      name: 'new',
      rows: [
        { meeting: 'a', kind: 'project' as const, name: 'genuine new' },
        { meeting: 'b', kind: 'project' as const, name: 'privatep' },
      ],
    },
  ];
  const r = run(layer, { deny: new Set(['b:p']) });
  expect(r.total).toMatchObject({ covered: 1, novel: 1, unknown: 1, verified: 0 });
  expect(r.total.project.hit).toBe(0);
});
it('counts a whole meeting as risky if any proposed organization disagrees even when its project matches', () => {
  const r = run([{ name: 'base', rows: [proposal('a', 'p'), proposal('a', 'org')] }], {
    refs: [...refs, { meetingId: 'a', kind: 'client', scopeId: 'o2' }],
    catalog: [...catalog, { ...catalog[2], id: 'o2' }],
  });
  expect(r.total).toMatchObject({ risk: 1, verified: 0, covered: 1 });
});
it('makes predictions before measuring reference agreement and never resolves a tie using reference labels', () => {
  const layers = [{ name: 'base', rows: [proposal('b', 'p'), proposal('b', 'q'), proposal('d', 'p')] }];
  expect(run(layers, { refs: [] }).total.covered).toBe(1);
  expect(run(layers).total.project.unknown).toBe(1);
  expect(() => run([], { workspace: '' })).toThrow(/workspace/);
});
it('exports exactly the counted baseline proposals without injecting membership labels', () => {
  const rows: { first: any[]; back: any[] } = { first: [], back: [] };
  const m = { id: 'a', date: '1', ingestedAt: '2', title: '海岛项目周会', text: '项目：海岛项目', names: [] };
  const r = arrivalCatalog(
    'w',
    [m],
    [{ ...catalog[0], name: '海岛项目' }],
    [],
    new Map(),
    new Set(),
    [],
    () => false,
    { first: new Set(), back: new Set() },
    rows,
  );
  expect(r.covered).toBe(1);
  expect(rows.first).toEqual([proposal('a', 'p')]);
  expect(rows.back).toEqual([proposal('a', 'p')]);
});
it('distinguishes unique coverage from order-dependent gain, including repeats within one method', () => {
  const x = { name: 'x', rows: [proposal('a', 'p'), proposal('b', 'p'), proposal('b', 'p')] };
  const y = { name: 'y', rows: [proposal('b', 'p'), proposal('c', 'p')] };
  for (const order of [
    [x, y],
    [y, x],
  ]) {
    const r = run(order);
    expect(r.layers.map((t) => t.exclusive)).toEqual([1, 1]);
    expect(r.layers.map((t) => t.added)).toEqual([2, 1]);
  }
});
it('measures mutually supporting votes and keeps a conflicting alternative out of the consensus', () => {
  const x = {
    name: 'x',
    rows: [proposal('a', 'p'), proposal('b', 'p'), proposal('b', 'p'), proposal('c', 'org')],
  };
  const y = { name: 'y', rows: [proposal('a', 'p'), proposal('b', 'q'), proposal('c', 'p')] };
  const r = run([x, y]);
  expect(r.support).toEqual({ one: 0, multiple: 3, sharedChoice: 1, opposingProjects: 1 });
  expect(r.uncontested.covered).toBe(1);
  expect(r.uncontested.project.hit).toBe(1);
  expect(r.uncontested.client.hit).toBe(0);
});
it('does not count the same derived grouping twice and will not treat two opposite candidates as agreement', () => {
  const n = { meeting: 'a', kind: 'client' as const, name: 'new organization' };
  const r = run([
    { name: 'x', rows: [n, n, proposal('b', 'p')] },
    { name: 'y', rows: [n, proposal('b', 'q')] },
    { name: 'z', rows: [proposal('b', 'p')] },
  ]);
  expect(r.uncontested.covered).toBe(1);
  expect(r.uncontested.novel).toBe(1);
  expect(r.support.opposingProjects).toBe(1);
});
it('chooses one best-supported identity and will not break ties with historical references or repeated copies', () => {
  const r = run([
    {
      name: 'x',
      rows: [
        proposal('a', 'p'),
        proposal('a', 'org'),
        proposal('b', 'p'),
        proposal('b', 'p'),
        proposal('c', 'p'),
      ],
    },
    { name: 'y', rows: [proposal('a', 'org'), proposal('b', 'org'), proposal('c', 'p')] },
    { name: 'z', rows: [proposal('c', 'q')] },
  ]);
  expect(r.bestSupported.covered).toBe(1);
  expect(r.bestSupported.client.unknown).toBe(1);
  expect(r.bestSupported.project.hit).toBe(0);
});
it('keeps the first layer as fallback and separately counts the corroborated additions', () => {
  const r = run([
    { name: 'x', rows: [proposal('a', 'p')] },
    { name: 'y', rows: [proposal('b', 'p'), proposal('d', 'org')] },
    { name: 'z', rows: [proposal('b', 'p')] },
  ]);
  expect(r.guarded.covered).toBe(2);
  expect(r.guarded.project.hit).toBe(2);
  expect(r.bestSupported.covered).toBe(1);
  expect(r.total.covered).toBe(3);
});
