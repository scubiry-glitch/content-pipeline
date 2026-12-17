import { expect, it } from 'vitest';
import { reviewNeighbors, type Neighbor } from '../../../scripts/knowledge/meeting-neighborhood.js';
import { pairAudit } from '../../../scripts/knowledge/meeting-pair-audit.js';
import { freezeStack } from '../../../scripts/knowledge/meeting-stack.js';
import { buildCaseIndex } from '../../../scripts/knowledge/meeting-fusion.js';

const row = (id: string, value: number, group = 'actor-a'): Neighbor => ({
  id,
  speech: value,
  semantic: value,
  stage: value,
  groups: group ? [group] : [],
});
const series = (n: number, id: string, start: number, group = 'actor-a') =>
  Array.from({ length: n }, (_, i) => row(id, start - i / 100, group));
const skew = [...series(4, 'p', 1), ...series(21, 'q', 0.8)];
it('compares nearby work against background prevalence, not just the number of votes', () => {
  const r = reviewNeighbors(skew);
  expect(r.common).toBe('q');
  expect(r.near).toBe('p');
  expect(r.distinct).toBe('p');
  expect(r.matched).toBe('p');
});
it('selects a rare identity when a larger project is a local plurality but underrepresented', () => {
  const r = reviewNeighbors([...series(3, 'p', 1), ...series(24, 'q', 0.8)]);
  expect(r.near).toBe('q');
  expect(r.distinct).toBe('p');
});
it('does not turn a missing competitor, one isolated case, or tied evidence into confirmation', () => {
  for (const rows of [
    series(20, 'p', 1),
    [row('p', 1), ...series(19, 'q', 0.8)],
    skew.map((t) => ({ ...t, speech: 0.4, stage: 0.3, semantic: 0.2 })),
  ]) {
    expect(reviewNeighbors(rows).distinct).toBeUndefined();
  }
  expect(reviewNeighbors(skew.map((t) => ({ ...t, speech: 0, stage: 0 }))).distinct).toBeUndefined();
});
it('compares within each shared subject instead of grouping unrelated teams into one alternative', () => {
  const disjoint = skew.map((t) => ({ ...t, groups: [t.id] }));
  expect(reviewNeighbors(disjoint).matched).toBeUndefined();
  const conflict = [...skew, ...series(4, 'q', 1, 'org-b'), ...series(21, 'p', 0.8, 'org-b')];
  expect(reviewNeighbors(conflict).matched).toBeUndefined();
});
it('removes an entire boundary tie, never breaks it by input order', () => {
  const rows = [...series(3, 'p', 1), ...series(12, 'q', 0.8).map(() => row('q', 0.5))];
  const r = reviewNeighbors(rows);
  expect(r.distinct).toBe('p');
  expect(reviewNeighbors(rows.reverse())).toEqual(r);
});

const docs = skew.map((t, i) => ({
  id: 'm' + i,
  workspace: 'w',
  family: 'g' + i,
  when: '2',
  nodes: [],
  text: t.id === 'p' ? 'private shared subject ' + i : 'unrelated content ' + i,
}));
const target = {
  id: 'target',
  workspace: 'w',
  family: 'target',
  when: '5',
  text: 'private shared subject target',
  nodes: [],
};
const refs = skew.map((t, i) => ({ meetingId: 'm' + i, scopeId: t.id, kind: 'project', boundAt: '3' }));
const catalog = ['p', 'q'].map((id) => ({
  workspace: 'w',
  id,
  name: 'confidential' + id,
  createdAt: '1',
  kind: 'project' as const,
  status: 'active',
}));
const input = {
  workspace: 'w',
  docs: [...docs, target],
  refs,
  catalog,
  roots: new Set<string>(),
  deny: new Set<string>(),
};
const people = input.docs.map((d) => ({ workspace: 'w', person: 'secret', meeting: d.id, at: '4' }));
const windows = new Map(
  input.docs.map(
    (d) => [d.id, [[d.text.includes('private') ? [1, 0] : [0, 1]], []]] as [string, number[][][]],
  ),
);
const run = (patch: Partial<typeof input> = {}, members = people) =>
  buildCaseIndex({ ...input, ...patch }, members, [], windows)([{ name: 'base', rows: [] }], true).history
    .review;
it('isolates the target, dates and versions, and never leaks participant IDs or text', () => {
  const r = run();
  expect(r.distinct.project.unknown).toBe(1);
  expect(r.matched.project.unknown).toBe(1);
  expect(JSON.stringify(r)).not.toMatch(/private|secret|confidential/);
  const late = run(
    {},
    people.map((t) => ({ ...t, at: '5' })),
  );
  expect(late.matched.covered).toBe(0);
  expect(late.distinct.project.unknown).toBe(1);
  expect(run({ refs: refs.map((r) => ({ ...r, boundAt: '5' })) }).distinct.covered).toBe(0);
  expect(run({ docs: input.docs.map((d) => ({ ...d, family: 'same' })) }).distinct.covered).toBe(0);
  expect(run({ deny: new Set(['target:p']) }).distinct.covered).toBe(0);
});
it('grades hidden target labels only after voting and counts gains separately from the baseline', () => {
  const withLabel = (scopeId: string) =>
    run({ refs: [...refs, { meetingId: 'target', scopeId, kind: 'project', boundAt: '1' }] });
  expect(withLabel('p').distinct.project.hit).toBe(1);
  expect(withLabel('q').distinct.project.conflict).toBe(1);
  expect(withLabel('p').retained.verified).toBe(1);
  expect(withLabel('p').removed.covered).toBe(0);
  const r = buildCaseIndex(
    input,
    people,
    [],
    windows,
  )([{ name: 'base', rows: [{ meeting: 'target', scope: 'q' }] }], true).history.review;
  expect(r.retained.covered).toBe(0);
  expect(r.combined.covered).toBe(1);
});
function audit(pairs: [string, string][], client = 'a', blocked = new Set<string>()) {
  const catalog2 = [...catalog, ...['a', 'b'].map((id) => ({ ...catalog[0], id, kind: 'client' as const }))];
  const scoring = freezeStack(
    {
      ...input,
      catalog: catalog2,
      refs: [
        { meetingId: 'target', scopeId: 'p', kind: 'project' },
        { meetingId: 'target', scopeId: 'a', kind: 'client' },
      ],
    },
    [],
    true,
  );
  const audit = pairAudit(blocked);
  const ids = pairs.map((_, i) => 'source' + i);
  for (const [k, kind] of (['project', 'client'] as const).entries())
    audit.observe(
      'target',
      kind,
      pairs.map((p, i) => ({ ...row(p[k], 1 - i * 0.03), source: ids[i] })),
    );
  return audit.report(
    scoring.score,
    scoring.guarded,
    new Map([
      [
        'target',
        [
          { kind: 'project', novel: false, id: 'p' },
          { kind: 'client', novel: false, id: client },
        ],
      ],
    ]),
  );
}
const compatible: [string, string][] = [
  ['p', 'a'],
  ['p', 'a'],
  ['p', 'a'],
  ['q', 'b'],
  ['q', 'b'],
  ['q', 'b'],
  ['q', 'b'],
  ['q', 'b'],
];
it('requires both labels on the same independent donor, and separates repeated, single and unseen pairs', () => {
  const result = audit(compatible);
  expect(result.repeated.verified).toBe(1);
  expect(result.joint.verified).toBe(1);
  expect(result.joint.project.hit).toBe(1);
  expect(result.joint.client.hit).toBe(1);
  expect(audit([['p', 'a']]).single.verified).toBe(1);
  expect(audit(compatible, 'b').unseen.risk).toBe(1);
  expect(audit(compatible, 'a', new Set(['target:p'])).joint.covered).toBe(0);
});
it('keeps a single independently corroborated label when an unseen pair disagrees with the joint hypothesis', () => {
  const r = audit(compatible, 'b');
  expect(r.overlap.project.hit).toBe(1);
  expect(r.overlap.client.conflict).toBe(0);
  expect(r.overlap.verified).toBe(1);
  expect(r.combined.verified).toBe(1);
});
it('never joins a project and client from different donors, the target, or conflicting source labels', () => {
  const scoring = freezeStack(input, [], true);
  const pairs = pairAudit(new Set());
  pairs.observe('target', 'project', [
    { ...row('p', 1), source: 'x' },
    { ...row('p', 1), source: 'target' },
    { ...row('p', 1), source: 'z' },
    { ...row('q', 1), source: 'z' },
  ]);
  pairs.observe(
    'target',
    'client',
    ['y', 'target', 'z'].map((source) => ({ ...row('a', 1), source })),
  );
  const r = pairs.report(
    scoring.score,
    scoring.guarded,
    new Map([
      [
        'target',
        [
          { id: 'p', kind: 'project', novel: false },
          { id: 'a', kind: 'client', novel: false },
        ],
      ],
    ]),
  );
  expect(r.missing.covered).toBe(1);
  expect(r.unseen.covered + r.joint.covered + r.repeated.covered + r.single.covered).toBe(0);
});
