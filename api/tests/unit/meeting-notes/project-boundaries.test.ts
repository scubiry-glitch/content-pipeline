import { expect, it } from 'vitest';
import { buildProjectCards } from '../../../src/modules/meeting-notes/scope/projectCards.js';
import { indexDefinitions } from '../../../src/modules/meeting-notes/scope/projectDefinitions.js';
import { boundaryModel, type Review } from '../../../src/modules/meeting-notes/scope/projectBoundaries.js';
import { boundaryReport, foldFor } from '../../../scripts/knowledge/meeting-boundaries.js';
const scopes = ['青峰二期', '临江改建'].map((name, i) => ({
  name,
  id: String(i),
  status: 'active',
  kind: 'project' as const,
  createdAt: '1',
}));
const encode = async (xs: string[]) =>
  xs.map((x) => [x.includes('泵站') ? [1, 0] : x.includes('堤防') ? [0, 1] : [0, 0]]);
function doc(id: string, p = 0, when = '2', named = false) {
  const name = named ? scopes[p].name : '',
    goal = p ? '完成堤防加固工程' : '完成泵站排水改造',
    job = p ? '提交堤防安全检查清单' : '提交泵站管道验收清单';
  return {
    id,
    when,
    workspace: 'w',
    title: name + '审议',
    text: name + goal + '。' + name + job + '。' + id + '。',
    goals: [name + goal],
    links: new Set<string>(),
    nodes: [{ key: 'k' + id, text: job, sourceText: name + job, kind: 'mn.commitment', actor: 'actor' + p }],
  };
}
const docs = [doc('a'), doc('b'), doc('c', 1), doc('d', 1), doc('q', 0, '6')];
const review = (meeting: string, scope = '0', accepted = true, at = '4'): Review => ({
  workspace: 'w',
  meeting,
  scope,
  accepted,
  at,
});
const labels = [review('a'), review('b'), review('c', '1'), review('d', '1')];
async function make(input = docs, feedback = labels, deny: string[] = [], catalog = scopes) {
  const cards = await buildProjectCards('w', input, catalog, new Set(deny), [], encode);
  const index = await indexDefinitions('w', cards, input, catalog, encode, true);
  return boundaryModel('w', index, catalog, feedback, new Set(deny));
}
it('uses independent positive meetings and a competing project with auditable work on both sides', async () => {
  const r = (await make())('q', 'arrival');
  expect(r.accepted).toBe('0');
  expect(new Set(r.support)).toEqual(new Set(['a', 'b']));
  expect(['c', 'd']).toContain(r.counter);
  expect(r.evidence).toContainEqual(expect.objectContaining({ current: 'kq', owner: true }));
});
it('drops late feedback and meetings, a held family and the current label even if present', async () => {
  const later = await make(docs, [...labels.slice(1), review('a', '0', true, '6'), review('q')]);
  expect(later('q', 'arrival').accepted).toBeUndefined();
  expect(later('q', 'assisted').accepted).toBe('0');
  expect(later('q', 'cold').accepted).toBeUndefined();
  const future = await make([{ ...docs[0], when: '7' }, ...docs.slice(1)]);
  expect(future('q', 'arrival').accepted).toBeUndefined();
  const held = await make([...docs, { ...doc('copy'), text: docs[0].text }]);
  expect(held('q', 'arrival', new Set(['copy'])).accepted).toBeUndefined();
});
it('a real negative example at equal similarity prevents binding', async () => {
  const model = await make([...docs, doc('x')], [...labels, review('x', '0', false)]);
  expect(model('q', 'arrival').accepted).toBeUndefined();
  expect(model('q', 'arrival').rejected).toBe('x');
});
it('excludes an ambiguous family, a denial, another workspace and a not-yet-created project', async () => {
  const duplicate = await make(
    [...docs, { ...doc('copy'), text: docs[0].text }],
    [...labels, review('copy', '1')],
  );
  const denied = await make(docs, labels, ['q:0']);
  const other = await make(docs, [{ ...labels[0], workspace: 'else' }, ...labels.slice(1)]);
  const later = await make(
    docs,
    labels,
    [],
    scopes.map((s) => ({ ...s, createdAt: '6' })),
  );
  for (const m of [duplicate, denied, other, later]) expect(m('q', 'arrival').accepted).toBeUndefined();
});
it('cold mode uses only grounded named sources and is invariant to feedback', async () => {
  const named = docs.map((d, i) => (i < 4 ? doc(d.id, i < 2 ? 0 : 1, '7', true) : d));
  const a = await make(named, []),
    b = await make(named, [review('a', '1'), review('b', '0', false)]);
  expect(a('q', 'cold').accepted).toBe('0');
  expect(b('q', 'cold')).toEqual(a('q', 'cold'));
  expect(a('q', 'arrival').accepted).toBeUndefined();
});
it('suppresses a project with no contrasting evidence, or a query with no Stage action', async () => {
  expect((await make(docs, labels.slice(0, 2)))('q', 'arrival').accepted).toBeUndefined();
  expect(
    (await make([...docs.slice(0, 4), { ...docs[4], nodes: [] }]))('q', 'arrival').accepted,
  ).toBeUndefined();
});
it('freezes family folds, excludes a held label and does not release any source identifiers', async () => {
  const model = await make();
  expect(new Set(Array.from({ length: 100 }, (_, i) => foldFor(String(i)))).size).toBe(5);
  const q = model('q', 'arrival');
  const stats = boundaryReport(
    [q],
    ['q'],
    [{ kind: 'project', scopeId: '0', meetingId: 'q' }],
    new Set(),
    (ids, picks) => ({ covered: picks.length }),
  );
  expect(stats.after.covered).toBe(1);
  expect(stats.accepted.hit).toBe(1);
  expect(JSON.stringify(stats)).not.toMatch(/kq|actor0|青峰/);
});

it('retains the complete score on a singleton, isolates the fixed holdout, and counts one vote per family', async () => {
  const { boundaryReplay } = await import('../../../scripts/knowledge/meeting-boundaries.js');
  const input = [...docs, { ...doc('copy'), text: docs[0].text }];
  const cards = await buildProjectCards('w', input, scopes, new Set(), [], encode);
  const index = await indexDefinitions('w', cards, input, scopes, encode, true);
  const db = { query: async () => ({ rows: [...labels, review('copy')] }) } as unknown as Parameters<
    typeof boundaryReplay
  >[0];
  const replay = await boundaryReplay(
    db,
    'w',
    index,
    scopes,
    [{ meetingId: 'q', scopeId: '0', kind: 'project' }],
    new Set(),
    new Set(['a']),
    new Set(['q', 'copy']),
    (_first, ids, links) => ({ total: ids.length, covered: links.length }),
  );
  const stats = replay(['q']);
  expect(stats.first.repeated).toBe(0);
  expect(stats.assisted.repeated).toBe(0);
  expect(stats.assisted.after).toEqual({ covered: 0, total: 1 });
});
it('keeps ineligible project identities out of training even if a past link was approved', async () => {
  const protectedScopes = scopes.map((s, i) => (i ? s : { ...s, name: '项目' }));
  const m = await make(docs, labels, [], protectedScopes);
  expect(m('q', 'arrival').accepted).toBeUndefined();
  expect(m('q', 'assisted').available).not.toContain('0');
});
it('does not query feedback without a scope and restricts both approval and denial reads to supplied IDs', async () => {
  const { readBoundaryReviews } = await import('../../../scripts/knowledge/meeting-boundaries.js');
  const calls: { sql: string; values: unknown[] }[] = [];
  const db = {
    query: async (sql: string, values: unknown[]) => {
      calls.push({ sql, values });
      return { rows: [] };
    },
  } as unknown as Parameters<typeof readBoundaryReviews>[0];
  await readBoundaryReviews(db, '', ['a']);
  await readBoundaryReviews(db, 'w', []);
  expect(calls).toHaveLength(0);
  await readBoundaryReviews(db, 'w', ['a', 'b']);
  expect(calls[0].values).toEqual(['w', ['a', 'b']]);
  expect(calls[0].sql).toContain('greatest(h.decided_at,m.bound_at)');
  expect(calls[0].sql.match(/workspace_id=\$1/g)?.length).toBeGreaterThanOrEqual(6);
  expect(calls[0].sql.match(/ANY\(\$2::text\[\]\)/g)).toHaveLength(2);
});

it('requires a prediction from each split and reports unique stable additions, not repeated votes', async () => {
  const { stableBoundaries } = await import('../../../scripts/knowledge/meeting-boundaries.js');
  const q = (await make())('q', 'arrival');
  expect(stableBoundaries([[q], [q], [q]])[0].accepted).toBe('0');
  expect(stableBoundaries([[q], [q], [{ ...q, accepted: '1' }]])[0].accepted).toBeUndefined();
  expect(stableBoundaries([[q], [], [q]])[0].accepted).toBeUndefined();
  expect(
    stableBoundaries([[q], [q], [{ ...q, support: ['b', 'j'], evidence: [] }]])[0].accepted,
  ).toBeUndefined();
  expect(() => stableBoundaries([[q]])).toThrow(/split/);
});

it('measures the chronological availability of decisions without counting a copy, a simultaneous review or a later source', async () => {
  const { reviewTimeline } = await import('../../../scripts/knowledge/meeting-boundaries.js');
  const recordings = [
    { id: 'a', when: '1', family: 'A' },
    { id: 'b', when: '2' },
    { id: 'copy', when: '3', family: 'A' },
    { id: 'end', when: '4' },
  ];
  const audit = reviewTimeline('w', recordings, [
    review('a', '0', true, '2'),
    review('end', '1', true, '1'),
    review('b', '1', false, '3'),
    { ...review('b', '1', true, '1'), workspace: 'other' },
  ]);
  expect(audit).toEqual({
    total: 4,
    withoutEarlierDecision: 3,
    withEarlierApproval: 1,
    withEarlierRejection: 1,
  });
});
