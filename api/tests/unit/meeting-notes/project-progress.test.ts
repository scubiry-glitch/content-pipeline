import { it, expect, vi } from 'vitest';
import { projectProgress, selectProgress } from '../../../src/modules/meeting-notes/scope/projectProgress.js';
import { progressReport } from '../../../scripts/knowledge/meeting-progress.js';
const make = (name = '青河改造') => ({
  id: 'm',
  workspace: 'w',
  when: '3',
  title: name + '开工部署',
  goals: ['落实排水管线迁移'],
  links: new Set<string>(),
  text: name + '明天迁移排水管线。' + name + '周五加固桥梁支座。',
  nodes: ['迁移排水管线', '加固桥梁支座'].map((s, i) => ({
    key: 'k' + i,
    kind: 'mn.commitment',
    text: s,
    sourceText: name + s,
  })),
});
const catalog = [
  {
    id: 'p',
    kind: 'project' as const,
    createdAt: '1',
    name: '青河改造',
    aliases: ['青改'],
    status: 'active',
  },
  { id: 'q', kind: 'project' as const, createdAt: '2', name: '新港扩建', aliases: [], status: 'active' },
];
const judge = vi.fn(async (xs: unknown[]) => xs.map(() => 'Y'));
const run = (d = make(), scopes = catalog, deny: string[] = [], protectedNames: string[] = []) =>
  projectProgress('w', [d], scopes, new Set(deny), protectedNames, judge);
it('verifies concrete decisions against the transcript without exposing identifiers to the model', async () => {
  judge.mockClear();
  const rows = await run();
  expect(selectProgress(rows, true)).toEqual([{ meeting: 'm', scope: 'p' }]);
  expect(rows[0].proofs.map((t) => t.key).sort()).toEqual(['k0', 'k1']);
  expect(judge).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(judge.mock.calls)).not.toMatch(/"k0"|"k1"|"workspace"|"scope"/);
});
it('a two-character alias alone cannot prove project identity', async () => {
  const d = make('青改');
  const rows = await run(d);
  expect(rows[0].canonical).toBe(false);
  expect(selectProgress(rows, true)).toEqual([]);
  expect(selectProgress(await run({ ...d, title: '青河改造开工' }), true)).toHaveLength(1);
});
it('deduplicates repeated statements and refuses a single proof with no project focus', async () => {
  const d = make();
  const rows = await run({
    ...d,
    title: '周会',
    text: d.text.split('。')[0] + '。' + d.text.split('。')[0] + '。',
  });
  expect(rows[0].proofs).toHaveLength(1);
  expect(selectProgress(rows, true)).toEqual([]);
});
it('separates first classification from retrospective assignment when the project is created later', async () => {
  const rows = await run({ ...make(), when: '1' });
  expect(selectProgress(rows, true)).toEqual([]);
  expect(selectProgress(rows, false)).toHaveLength(1);
});
it('ignores cross-workspace, withdrawn, protected, denied and inactive projects', async () => {
  const d = make();
  for (const rows of [
    await run({ ...d, workspace: 'x' }),
    await run({ ...d, text: d.text + '本次不涉及青河改造。' }),
    await run(d, catalog, ['m:p']),
    await run(d, catalog, [], ['青河改造']),
    await run(
      d,
      catalog.map((c) => ({ ...c, status: 'archived' })),
    ),
  ])
    expect(selectProgress(rows, false)).toEqual([]);
});
it('rejects ambiguous names, summary-only, negated or unrelated statements and non-action nodes', async () => {
  const d = make();
  const cases = [
    await run(d, [...catalog, { ...catalog[0], id: 'other' }]),
    await run({ ...d, text: '青河改造建成多年。' }),
    await run({ ...d, nodes: d.nodes.map((t) => ({ ...t, kind: 'mn.question' })) }),
    await run({ ...d, nodes: d.nodes.map((t) => ({ ...t, sourceText: '' })) }),
    await run({ ...d, text: '例如青河改造迁移排水管线。' }),
  ];
  for (const rows of cases) expect(selectProgress(rows, true)).toEqual([]);
});
it('requires the independent project check and refuses malformed answers', async () => {
  judge
    .mockImplementationOnce(async (xs) => xs.map(() => 'Y'))
    .mockImplementationOnce(async (xs) => xs.map(() => 'N'));
  expect(selectProgress(await run(), true)).toEqual([]);
  judge.mockImplementationOnce(async () => []);
  await expect(run()).rejects.toThrow(/count/);
});
it('keeps contested work separate without ranking by mention count', async () => {
  const a = make(),
    b = make('新港扩建');
  const rows = await run({
    ...a,
    title: a.title + '和' + b.title,
    text: a.text + b.text,
    nodes: [...a.nodes, ...b.nodes.map((n) => ({ ...n, key: 'b' + n.key }))],
  });
  expect(selectProgress(rows, true)).toEqual([]);
});
it('never replaces covered meetings or scores unavailable and rejected labels as confirmed gains', async () => {
  const rows = await run();
  const score = (ids: string[], links: { meeting: string; scope: string }[]) => ({
    covered: ids.filter((x) => x === 'done' || links.some((l) => l.meeting === x)).length,
  });
  const result = progressReport(
    ['done', 'm'],
    [...rows, { ...rows[0], meeting: 'done' }],
    true,
    [{ meetingId: 'm', scopeId: 'q', kind: 'project' }],
    new Set(['m:q']),
    score,
  );
  expect(result.strict).toMatchObject({ hit: 0, conflict: 0, unknown: 1 });
  expect(result.after.covered).toBe(2);
  expect(JSON.stringify(result)).not.toMatch(/青河|k0/);
});

it('replays a proposed project once without overriding a client, a project, or an exclusion', async () => {
  const { goalReport } = await import('../../../scripts/knowledge/meeting-goals.js');
  const { businessReport } = await import('../../../scripts/knowledge/meeting-report.js');
  const all = [...catalog, { id: 'c', kind: 'client' as const, name: '北源物流', status: 'active' }];
  const refs = [{ meetingId: 'm', scopeId: 'p', kind: 'project', boundAt: '4' }];
  const report = businessReport([make()], all, refs, [], new Map(), new Map(), () => []);
  const score = (existing: string[] = [], extra = ['p'], deny: string[] = []) => {
    const proposals = (scopes: string[]) => scopes.map((scope) => ({ meeting: 'm', scope }));
    const g = goalReport(
      [make()],
      all,
      new Set(deny),
      proposals(existing),
      [],
      new Map(),
      true,
      report,
      [],
      refs,
      [],
      [],
    );
    return g.withCards(['m'], [], [], [], [], proposals(extra));
  };
  expect(score().project.hit).toBe(1);
  expect(score(['q']).project.conflict).toBe(1);
  expect(score(['c']).project.miss).toBe(1);
  expect(score([], ['p', 'q']).covered).toBe(0);
  expect(score([], ['p'], ['m:p']).covered).toBe(0);
  expect(score([], ['p', 'p']).project.hit).toBe(1);
});
