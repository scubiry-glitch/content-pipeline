import { it, expect, vi } from 'vitest';
import {
  buildProjectCards,
  applyProjectCards,
} from '../../../src/modules/meeting-notes/scope/projectCards.js';
const scopes = [
  { id: 'a', name: '春木工程', aliases: ['春木改造'], description: '堤坝排水泵维修' },
  { id: 'b', name: '冬麦工程', description: '厂区供电电缆布设' },
].map((s) => ({ ...s, kind: 'project' as const, status: 'active' }));
function doc(id: string, p = 0, when = '1', named = true) {
  const s = scopes[p];
  const name = named ? s.name : '';
  const work = s.description;
  return {
    id,
    workspace: 'w',
    when,
    title: name + '日程',
    goals: [name + '讨论' + work],
    text: name + '安排' + work + '。' + name + '已完成' + work + '。记录' + id + '。',
    nodes: [
      {
        key: 'k' + id,
        kind: 'mn.commitment',
        sourceText: name + '启动' + work,
        text: '附注' + id,
        actor: 'shared',
      },
    ],
    links: new Set<string>(),
  };
}
const a = doc('a1'),
  b = doc('a2'),
  c = doc('b1', 1),
  d = doc('b2', 1),
  q = doc('query', 0, '4', false);
const encode = vi.fn(async (xs: string[]) =>
  xs.map((x) => (x.includes('排水泵') ? [[1, 0]] : x.includes('电缆') ? [[0, 1]] : [])),
);
async function run(
  rows = [a, b, c, d, q],
  denied: string[] = [],
  first = true,
  history: { meetingId: string; scopeId: string; boundAt: string; confirmed: boolean }[] = [],
  held: string[] = [],
) {
  const cards = await buildProjectCards('w', rows, scopes, new Set(denied), [], encode);
  return applyProjectCards(cards, first, history, new Set(held)).find((t) => t.meeting === 'query');
}
it('learns a project from recurring objectives, delivery and speech even if the target never names it', async () => {
  encode.mockClear();
  const result = await run();
  expect(result).toMatchObject({ distinct: 'a', supported: 'a', named: [], sources: ['a1', 'a2'] });
  expect(JSON.stringify(encode.mock.calls)).not.toMatch(/春木|冬麦|附注|shared/);
});
it('separates the target family, exact copies, later evidence and other tenants', async () => {
  for (const x of [
    { ...b, text: a.text },
    { ...b, when: '4' },
    { ...b, workspace: 'other' },
    { ...b, text: q.text },
    { ...b, family: 'query' },
  ]) {
    expect((await run([a, x, c, d, q]))?.distinct).toBeUndefined();
  }
  expect((await run([a, { ...b, when: '4' }, c, d, q], [], false))?.distinct).toBe('a');
});
it('does not treat a competing project, missing channel, explicit exclusion or shared actor as support', async () => {
  const rival = doc('other', 1);
  rival.goals = a.goals.map((s) => s.replace('春木工程', '冬麦工程'));
  rival.text = a.text.replaceAll('春木工程', '冬麦工程') + ' 冲突';
  rival.nodes = [{ ...a.nodes[0], sourceText: a.nodes[0].sourceText.replace('春木工程', '冬麦工程') }];
  for (const rows of [
    [a, b, rival, c, d, q],
    [a, b, q],
    [a, b, c, d, { ...q, goals: [] }],
    [a, b, c, d, { ...q, text: q.text + '不属于春木工程。' }],
    [a, b, c, d, { ...q, title: '冬麦工程验收' }],
  ])
    expect((await run(rows))?.supported).toBeUndefined();
  expect((await run(undefined, ['query:a']))?.profile).not.toBe('a');
  expect((await run(undefined, ['a1:a']))?.distinct).toBeUndefined();
});
it('limits past labels to pre-existing operator feedback outside all held families, never uses labels for cold replay', async () => {
  const h = { meetingId: 'a2', scopeId: 'a', boundAt: '3', confirmed: true };
  const rows = [a, doc('a2', 0, '1', false), c, d, q];
  expect((await run(rows, [], true, [h]))?.supported).toBe('a');
  for (const r of [
    { ...h, boundAt: '4' },
    { ...h, confirmed: false },
  ])
    expect((await run(rows, [], true, [r]))?.supported).toBeUndefined();
  expect((await run(rows, [], true, [h], ['a2']))?.supported).toBeUndefined();
  expect((await run(rows, [], false, [h]))?.supported).toBeUndefined();
});

it('measures unseen projects separately without substituting a prior project or reporting identifiers', async () => {
  const { projectCardReport } = await import('../../../scripts/knowledge/meeting-project-cards.js');
  const row = (await run())!;
  const refs = [{ meetingId: 'query', scopeId: 'a', kind: 'project' }];
  const stats = projectCardReport([row], refs, new Set(), ['query'], () => ({
    covered: 1,
    project: { hit: 0, conflict: 0, unverified: 1 },
  }));
  expect(stats).toMatchObject({ known: 1, unnamed: 1, reachable: 1, repeatable: 1 });
  expect(stats.modes.supported).toMatchObject({ hit: 1, unnamedHit: 1, added: 0, addedHits: 0 });
  expect(JSON.stringify(stats)).not.toContain('query');
});
it('freezes neighbors without labels, counts ties, and excludes conflicting renditions and future meetings', async () => {
  const { projectNeighborhood } = await import('../../../scripts/knowledge/meeting-project-cards.js');
  const { findProjectNeighbors } = await import('../../../src/modules/meeting-notes/scope/projectCards.js');
  const copy = { ...a, id: 'copy', text: a.text + ' duplicate', family: a.id };
  const index = await buildProjectCards(
    'w',
    [a, copy, b, c, d, q, doc('later', 0, '5')],
    scopes,
    new Set(),
    [],
    encode,
  );
  const evidence = findProjectNeighbors(index, true);
  const current = evidence.find((r) => r.meeting === q.id)!;
  expect(current.hits.slice(0, 2).map((h) => h.id)).toEqual(['a1', 'a2']);
  expect(current.hits.map((h) => h.id)).not.toContain('later');
  const refs = [a, b, q, c, d].map((r) => ({
    meetingId: r.id,
    scopeId: [a, b, q].includes(r) ? 'a' : 'b',
    kind: 'project',
  }));
  const r = projectNeighborhood(evidence, refs, new Set(), ['query']);
  expect(r.all).toMatchObject({ known: 1, nearest: 1, match: 1, withinFive: 1 });
  expect(r.unnamed.match).toBe(1);
  expect(JSON.stringify(r)).not.toMatch(/query|a1|a2/);
  expect(
    projectNeighborhood(evidence, [...refs, { ...refs[0], meetingId: 'copy', scopeId: 'b' }], new Set(), [
      'query',
    ]).all.nearest,
  ).toBe(0);
});
it('drops contradictory project examples in one family and ignores inactive and protected names', async () => {
  const pair = { ...c, family: b.id };
  const rows = [a, b, pair, d, q];
  expect((await run(rows))?.repeated).not.toContain('a');
  const active = await buildProjectCards('w', [a, b, c, d, q], scopes, new Set(), ['春木工程'], encode);
  expect(applyProjectCards(active, false).find((t) => t.meeting === q.id)?.available).not.toContain('a');
  const blocked = await buildProjectCards(
    'w',
    [a, b, c, d, q],
    scopes.map((s) => (s.id === 'a' ? { ...s, status: 'closed' } : s)),
    new Set(),
    [],
    encode,
  );
  expect(blocked.projects.map((p) => p.id)).toEqual(['b']);
});
it('does not merge project verification into ordinary coverage, or count an exclusion as an unnamed success', async () => {
  const { projectCardReport } = await import('../../../scripts/knowledge/meeting-project-cards.js');
  const row = (await run())!;
  const ref = { meetingId: 'query', scopeId: 'a', kind: 'project' };
  const base = (covered: number) => () => ({ covered, project: { hit: 0, conflict: 0, unverified: 0 } });
  const r = projectCardReport([row], [ref], new Set(), ['query'], base(1));
  expect(r.modes.supported).toMatchObject({ hit: 1, addedHits: 1, newCoverage: 0 });
  expect(
    projectCardReport([row], [ref], new Set(['query:a']), ['query'], base(0)).modes.supported,
  ).toMatchObject({ hit: 0, added: 0, newCoverage: 0 });
  expect(projectCardReport([row], [], new Set(), ['query'], base(0)).modes.supported).toMatchObject({
    hit: 0,
    unknown: 1,
    addedUnknown: 1,
    newUnknown: 1,
  });
});
it('audits project readiness per project, counting one version per family, with no aggregate identity leaks', async () => {
  const { projectInventory } = await import('../../../scripts/knowledge/meeting-project-cards.js');
  const cards = await buildProjectCards(
    'w',
    [a, { ...b, family: a.id }, c, d, q],
    scopes,
    new Set(),
    [],
    encode,
  );
  const stats = projectInventory(cards, scopes);
  expect(stats).toMatchObject({ projects: 2, described: 2, aliased: 1, one: 1, repeated: 1, empty: 0 });
  expect(JSON.stringify(stats)).not.toMatch(/春木|冬麦|a1|a2/);
});
it('only applies an independently supported named project to an unassigned meeting, preserving the original baseline', async () => {
  const { goalReport } = await import('../../../scripts/knowledge/meeting-goals.js');
  const { businessReport } = await import('../../../scripts/knowledge/meeting-report.js');
  const named = doc('query', 0, '4');
  const vote = (await run([a, b, c, d, named]))!;
  const refs = [{ meetingId: 'query', scopeId: 'a', kind: 'project', boundAt: '5' }];
  const report = businessReport([named], scopes, refs, [], new Map(), new Map(), () => []);
  const score = (existing: string[] = [], denied: string[] = []) =>
    goalReport(
      [named],
      scopes,
      new Set(denied),
      existing.map((scope) => ({ meeting: 'query', scope })),
      [],
      new Map(),
      true,
      report,
      [],
      refs,
      [],
      [],
    );
  expect(score().reviewed(['query']).covered).toBe(0);
  expect(score().withCards(['query'], [vote])).toMatchObject({ covered: 1, project: { hit: 1 } });
  expect(score(['b']).withCards(['query'], [vote]).project).toMatchObject({ hit: 0, conflict: 1 });
  expect(score([], ['query:a']).withCards(['query'], [vote]).covered).toEqual(0);
  for (const row of [
    { ...vote, named: [] },
    { ...vote, sources: ['a1', 'a1'] },
    { ...vote, keys: [] },
    { ...vote, named: ['a', 'b'] },
  ]) {
    expect(score().withCards(['query'], [row]).covered).toBe(0);
  }
});
it('only diagnoses sibling or ancestor confusion and never promotes it to a project match', async () => {
  const { projectNeighborhood } = await import('../../../scripts/knowledge/meeting-project-cards.js');
  const entries = [
    { meeting: 'query', named: [], hits: [{ id: 'old', members: ['old'], score: 1 }], available: [['old']] },
  ];
  const labels = [
    { meetingId: 'query', kind: 'project', scopeId: 'a' },
    { meetingId: 'old', kind: 'project', scopeId: 'b' },
  ];
  const measure = (parents: Map<string, string>) =>
    projectNeighborhood(entries, labels, new Set(), ['query'], parents).all;
  expect(
    measure(
      new Map([
        ['a', 'root'],
        ['b', 'root'],
      ]),
    ),
  ).toMatchObject({ match: 0, conflict: 1, relatedConflict: 1 });
  expect(measure(new Map([['a', 'b']]))).toMatchObject({ match: 0, conflict: 1, relatedConflict: 1 });
  expect(
    measure(
      new Map([
        ['a', 'b'],
        ['b', 'a'],
      ]),
    ),
  ).toMatchObject({ match: 0, conflict: 1, relatedConflict: 0 });
  expect(measure(new Map())).toMatchObject({ match: 0, conflict: 1, relatedConflict: 0 });
});
