import { expect, it } from 'vitest';
import { readEdgeTimes, sequenceIndex, sequenceReport } from '../../../scripts/knowledge/meeting-sequence.js';
import { shortlistReport } from '../../../scripts/knowledge/meeting-shortlist.js';

const phrase = '交接港口仓储租赁合同';
const doc = (id: string, when: string, kind = 'mn.commitment', actor = 'secret') => ({
  id,
  workspace: 'w',
  family: id,
  when,
  text: '现场原话' + phrase + id,
  nodes: [{ key: kind + ':' + id, kind, actor, originalAction: true, sourceText: phrase, quote: phrase }],
});
const a = doc('a', '2'),
  b = doc('b', '3'),
  c = doc('c', '4', 'mn.decision');
const days = new Map([
  ['a', '2025-01-01'],
  ['b', '2025-01-08'],
  ['c', '2025-01-15'],
]);
const edge = {
  workspaceId: 'w',
  id: 'edge',
  meeting: 'b',
  prior: 'a',
  source: 'mn.meeting:b',
  target: 'mn.commitment:a',
  rel: 'progresses',
  quote: phrase,
};
const pair = (docs = [a, b, c], edges = [edge], dates = days) =>
  sequenceIndex('w', docs, { days: dates, edges });
it('represents anchored commitment continuity, responsibility and a separately quoted progress edge', () => {
  const x = pair()('b', 'a', true);
  expect(x.time).toBeGreaterThan(0);
  expect(x.delivery).toBeGreaterThan(0);
  expect(x.owner).toBeGreaterThan(0);
  expect(x.edge).toBe(1);
  expect(x.change).toBe(0);
});
it('counts a decision transition without treating its proposer as a commitment owner', () => {
  const x = pair()('c', 'b', true);
  expect(x.change).toBeGreaterThan(0);
  expect(x.owner).toBe(0);
  expect(x.edge).toBe(0);
});
it('rejects missing quotes, unanchored paraphrases and summary-only material', () => {
  for (const patch of [
    { originalAction: false },
    { quote: '不在原文中的引文' },
    { sourceText: '完全不同的物料' },
  ]) {
    const x = pair([a, { ...b, nodes: [{ ...b.nodes[0], ...patch }] }], [])('b', 'a', true);
    expect(x.delivery + x.change + x.owner).toBe(0);
  }
});
it('isolates foreign and duplicate sources, simultaneous arrivals and inversions of event time', () => {
  for (const patch of [{ workspace: 'other' }, { family: 'b' }, { when: '3' }, { when: '4' }])
    expect(pair([{ ...a, ...patch }, b])('b', 'a', true).time).toBe(0);
  const reversed = new Map([
    ['a', '2025-01-20'],
    ['b', '2025-01-12'],
  ]);
  expect(pair([a, b], [], reversed)('b', 'a', true).time).toBe(0);
  expect(pair()('a', 'b', false).delivery).toBeGreaterThan(0);
  expect(pair()('a', 'b', false).edge).toBe(1);
});
it('does not infer event order within a day, on invalid dates or from an unrelated edge', () => {
  for (const date of ['2025-01-08', '2025-02-30', ''])
    expect(
      pair(
        [a, b],
        [edge],
        new Map([
          ['a', date],
          ['b', '2025-01-08'],
        ]),
      )('b', 'a', true).time,
    ).toBe(0);
  for (const patch of [
    { workspaceId: 'x' },
    { target: 'mn.commitment:z' },
    { quote: '无关的进展材料' },
    { source: 'mn.meeting:c' },
    { rel: 'based_on' },
  ])
    expect(pair([a, b], [{ ...edge, ...patch }])('b', 'a', true).edge).toBe(0);
});
it('requires two verified decisions for a reaffirmation', () => {
  const prior = doc('a', '2', 'mn.decision');
  const relation = {
    ...edge,
    meeting: 'c',
    source: 'mn.decision:c',
    target: 'mn.decision:a',
    rel: 'reaffirms',
  };
  const x = pair([prior, c], [relation])('c', 'a', true);
  expect(x.decision).toBeGreaterThan(0);
  expect(x.edge).toBe(1);
  expect(x.owner).toBe(0);
  expect(pair([a, c], [relation])('c', 'a', true).edge).toBe(0);
});
const docs = [a, b, c];
const catalog = ['p', 'q'].map((id) => ({
  workspace: 'w',
  id,
  name: 'secret' + id,
  kind: 'project' as const,
  status: 'active',
  createdAt: '1',
}));
const refs = docs.map((d) => ({ meetingId: d.id, scopeId: 'p', kind: 'project', boundAt: d.when }));
const input = { workspace: 'w', docs, catalog, refs, deny: new Set<string>(), roots: new Set<string>() };
const streams = new Map(
  docs.map((d) => [
    d.id,
    [
      [],
      [],
      [
        { id: 'q', score: 2, similarity: 2 },
        { id: 'p', score: 1, similarity: 1 },
      ],
    ],
  ]),
);
it('freezes the previous shortlist and compares recovered mistakes with lost hits', () => {
  const r = sequenceReport(input, [], true, () => 0, [], streams, { days, edges: [edge] });
  const baseline = shortlistReport(input, [], true, () => 0, [], streams);
  expect(r.baseline).toEqual(baseline);
  expect(r.sequence.any.five).toBe(baseline.any.five);
  expect(r.sequence.delta.any).toMatchObject({ missed: 3, recovered: 0, lost: 0 });
  expect(JSON.stringify(r)).not.toMatch(/secret|仓储/);
});
it('reports the unknown-directory sequence separately without turning it into a binding', () => {
  const late = catalog.map((s) => ({ ...s, createdAt: '8' }));
  const r = sequenceReport({ ...input, catalog: late }, [], true, () => 0, [], streams, {
    days,
    edges: [edge],
  });
  expect(r.cold?.work.any).toMatchObject({ late: 3, prior: 2, one: 2 });
  expect(r.sequence.trial.covered).toBe(0);
});
it('measures how many late meetings the available work evidence can possibly connect', () => {
  const late = catalog.map((s) => ({ ...s, createdAt: '9' }));
  const rows = [a, { ...b, nodes: [] }, c];
  const r = sequenceReport({ ...input, docs: rows, catalog: late }, [], true, () => 1, [], streams, {
    days,
    edges: [],
  });
  expect(r.cold?.calendar.any).toMatchObject({ reachable: 2, retained: 2, gained: 0, lost: 0 });
  expect(r.cold?.work.any).toMatchObject({ reachable: 1, retained: 1, gained: 0, lost: 1 });
});
it('counts a correction when the nearest import is unrelated but an older promise matches', () => {
  const late = catalog.map((s) => ({ ...s, createdAt: '9' }));
  const rows = [a, { ...b, nodes: [] }, c];
  const r = sequenceReport(
    {
      ...input,
      docs: rows,
      catalog: late,
      refs: refs.map((x) => (x.meetingId === 'b' ? { ...x, scopeId: 'q' } : x)),
    },
    [],
    true,
    () => 0,
    [],
    streams,
    { days, edges: [] },
  );
  expect(r.cold?.work.any).toMatchObject({ reachable: 1, retained: 0, gained: 1, lost: 0 });
});
it('distinguishes a verified progress edge from independent overlap and rejects empty participants', () => {
  const x = pair([a, { ...b, nodes: [] }])('b', 'a', true);
  expect(x.edge).toBe(1);
  expect(x.delivery + x.change + x.owner).toBe(0);
  expect(pair([a, doc('b', '3', 'mn.commitment', 'another')])('b', 'a', true).owner).toBe(0);
});
it('tracks real rank flips while keeping the available candidate set and exact-hit accounting fixed', () => {
  const batch = Array.from({ length: 36 }, (_, i) => doc('group' + i, '3'));
  const refs = batch.map((d, i) => ({
    meetingId: d.id,
    kind: 'project',
    scopeId: i < 18 ? 'p' : 'q',
    boundAt: '4',
  }));
  const dates = new Map(
    batch.map((d, i) => [d.id, (i < 18 ? '2024-01-' : '2025-01-') + String(1 + (i % 18)).padStart(2, '0')]),
  );
  const lanes = new Map(batch.map((d) => [d.id, streams.get('a')!]));
  const r = sequenceReport({ ...input, docs: batch, refs }, [], false, () => 0, [], lanes, {
    days: dates,
    edges: [],
  });
  expect(r.calendar.delta.project.recovered).toBeGreaterThan(0);
  expect(r.calendar.any.five).toBe(batch.length);
  const { recovered, lost, retained } = r.calendar.delta.project;
  expect(r.calendar.trial.project.hit).toBe(retained + recovered);
  expect(r.baseline.trial.project.hit).toBe(retained + lost);
  expect(r.cold).toBeUndefined();
});
it('audits the creation time of the actual chosen edge against the earliest active target scope', () => {
  const late = catalog.map((s) => ({ ...s, createdAt: '8' }));
  for (const [at, key] of [
    ['7', 'before'],
    ['8', 'later'],
    ['9', 'later'],
    ['', 'unknown'],
  ] as const) {
    const r = sequenceReport({ ...input, catalog: late }, [], true, () => 0, [], streams, {
      days,
      edges: [edge],
      edgeTimes: new Map([['edge', at]]),
    });
    expect(r.edgeTime?.[key]).toBe(1);
    expect(r.cold?.edgeOnly.any.one).toBe(1);
  }
});
it('does not credit an unrelated earlier edge as evidence before the directory', () => {
  const late = catalog.map((s) => ({ ...s, createdAt: '8' }));
  const other = { ...edge, id: 'wrong', target: 'mn.commitment:z' };
  const r = sequenceReport({ ...input, catalog: late }, [], true, () => 0, [], streams, {
    days,
    edges: [other, edge],
    edgeTimes: new Map([
      ['wrong', '1'],
      ['edge', '9'],
    ]),
  });
  expect(r.edgeTime).toEqual({ before: 0, later: 1, unknown: 0 });
});
it('reads timestamps only for the current workspace and active candidate relations', async () => {
  let calls = 0;
  const db = {
    query: async (sql: string, params?: unknown[]) => {
      calls++;
      expect(sql).toContain('workspace_id=$1');
      expect(sql).toContain("status='active'");
      expect(sql).toContain("layer='L2'");
      expect(params).toEqual(['w', ['edge']]);
      return { rows: [{ id: 'edge', at: '7' }] };
    },
  };
  const other = { ...edge, id: 'foreign', workspaceId: 'x' };
  expect((await readEdgeTimes(db, 'w', [other])).size).toBe(0);
  expect((await readEdgeTimes(db, 'w', [edge, other])).get('edge')).toBe('7');
  expect(calls).toBe(1);
});
