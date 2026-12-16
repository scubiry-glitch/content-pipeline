import { it, expect, vi } from 'vitest';
import { buildProjectCards } from '../../../src/modules/meeting-notes/scope/projectCards.js';
import { indexDefinitions } from '../../../src/modules/meeting-notes/scope/projectDefinitions.js';
import {
  projectTimeline,
  readTimelineDates,
} from '../../../src/modules/meeting-notes/scope/projectTimeline.js';
import { timelineReport, projectGaps } from '../../../scripts/knowledge/meeting-timeline.js';
const catalog = ['江湾一期', '北港建设'].map((name, i) => ({
  name,
  id: String(i),
  kind: 'project' as const,
  status: 'active',
  createdAt: '0',
}));
const encode = async (xs: string[]) => xs.map((t) => [t.includes('泵站') ? [1, 0] : [0, 1]]);
function doc(id: string, when: string, p = -1, actor = 'keeper') {
  const name = catalog[p]?.name ?? '',
    job = ({ a: '编制', q: '提交', b: '验收' } as Record<string, string>)[id] ?? '签订';
  const action = name + job + '泵站管道压力测试报告',
    goal = name + '完成排水泵站升级';
  return {
    id,
    workspace: 'w',
    when,
    title: name + '例会',
    goals: [goal],
    text: goal + '。' + action + '。记录' + id + '。',
    nodes: [{ key: 'mn.commitment:' + id, kind: 'mn.commitment', actor, text: action, sourceText: action }],
    links: new Set<string>(),
  };
}
const a = doc('a', '1', 0),
  q = doc('q', '3'),
  b = doc('b', '4', 0);
const days = new Map([
  ['a', '2026-01-01'],
  ['q', '2026-01-10'],
  ['b', '2026-01-20'],
]);
const due = new Map([['mn.commitment:a', '2026-01-10']]);
const yes = vi.fn(async (xs: unknown[]) => xs.map(() => 'P'));
async function run(
  docs = [a, q, b],
  dates = days,
  judge: (xs: unknown[]) => Promise<string[]> = yes,
  deny: string[] = [],
  dueDates = due,
  scopes = catalog,
) {
  const cards = await buildProjectCards('w', docs, scopes, new Set(deny), [], encode);
  const idx = await indexDefinitions('w', cards, docs, scopes, encode, true);
  return projectTimeline(
    'w',
    idx,
    docs,
    scopes,
    { days: dates, due: dueDates },
    new Set(deny),
    new Set(['q']),
    judge,
  );
}
it('uses the due deliverable and owner without a project name and masks titles and actor IDs in local checks', async () => {
  yes.mockClear();
  const r = await run();
  expect(r.first[0]).toMatchObject({ meeting: 'q', accepted: '0', named: [] });
  expect(r.first[0].links[0]).toMatchObject({
    other: 'a',
    owner: true,
    onTime: true,
    current: 'mn.commitment:q',
    source: 'mn.commitment:a',
  });
  expect(r.back[0].bracket).toBe('0');
  expect(JSON.stringify(yes.mock.calls)).not.toMatch(/江湾一期|keeper|mn.commitment/);
});
it('orders evidence by actual day, never by ingestion and never makes later activity available on arrival', async () => {
  const r = await run([{ ...a, when: '5' }, q, { ...b, when: '1' }]);
  expect(r.first[0].links).toEqual([]);
  expect(r.back[0].bracket).toBe('0');
  const [first] = (await run([q, { ...a, when: q.when }])).first;
  expect(first.links).toEqual([]);
});
it('excludes same-day peers, copies and missing dates, and cannot infer dates from upload timestamps', async () => {
  for (const r of [
    await run([q, { ...a, text: q.text }]),
    await run(
      [a, q],
      new Map([
        ['a', days.get('q')!],
        ['q', days.get('q')!],
      ]),
    ),
    await run([a, q], new Map()),
    await run([q, { ...a, workspace: 'x' }]),
  ])
    expect(r.first[0]?.accepted).toBeUndefined();
});
it('refuses denied, competing and unavailable project identities', async () => {
  expect((await run([a, q, b], days, yes, ['q:0'])).back[0].accepted).toBeUndefined();
  expect((await run([a, q, doc('b', '4', 1)])).back[0].accepted).toBeUndefined();
  expect(
    (
      await run(
        [a, q],
        days,
        yes,
        [],
        due,
        catalog.map((s) => ({ ...s, createdAt: q.when })),
      )
    ).first[0].accepted,
  ).toBeUndefined();
});
it('does not rely on deadlines alone, a repeated proposal, or an unexplained owner switch', async () => {
  for (const r of [
    await run([a, q], days, async (xs) => xs.map(() => 'R')),
    await run([a, doc('q', '3', -1, 'different')]),
    await run([a, q], days, yes, [], new Map()),
  ])
    expect(r.first[0].accepted).toBeUndefined();
  await expect(run([a, q], days, async () => [])).rejects.toThrow(/count/);
});
it('distinguishes explicit handover from simple owner change', async () => {
  const d = doc('q', '3', -1, 'different');
  const h = async (xs: unknown[]) => xs.map(() => 'H');
  expect((await run([a, d], days, h)).first[0].accepted).toBeUndefined();
  const r = await run([a, { ...d, text: d.text.replace('提交', '改由他接手提交') }], days, h);
  expect(r.first[0].links[0]).toMatchObject({ handover: true, owner: false });
  expect(r.first[0].accepted).toBe('0');
});
it('counts new links only, with reference conflicts and unverified choices separate', async () => {
  const { first } = await run();
  const score = (ids: string[], xs: { meeting: string; scope: string }[]) => ({ covered: xs.length });
  const report = (p: string) =>
    timelineReport(
      first,
      ['q'],
      p ? [{ meetingId: 'q', scopeId: p, kind: 'project' }] : [],
      new Set(),
      score,
    );
  expect(report('0').accepted).toMatchObject({ hit: 1, unnamedHit: 1 });
  expect(report('1').accepted.conflict).toBe(1);
  expect(report('').accepted.unknown).toBe(1);
  expect(JSON.stringify(report('0'))).not.toMatch(/江湾|keeper|mn.commitment/);
});
it('reads explicit event and commitment dates within one workspace, no creation default', async () => {
  const query = vi.fn(async (_sql: string, _args?: unknown[]) => ({ rows: [] }));
  await readTimelineDates({ query }, 'w', ['a']);
  expect(query.mock.calls.length).toBeGreaterThan(0);
  for (const [sql, args] of query.mock.calls) {
    expect(sql).toContain('workspace_id=$1');
    expect(sql).toContain('ANY($2::text[])');
    expect(args).toEqual(['w', ['a']]);
  }
  expect(query.mock.calls[0][0]).toContain('occurred_at');
  expect(query.mock.calls[0][0]).not.toContain('created_at');
});
it('requires two independent meetings to bracket the same action', async () => {
  const pair = [{ ...a, family: 'same' }, q, { ...b, family: 'same' }];
  const r = await run(pair, days, yes, [], new Map());
  expect(r.back[0].bracket).toBeUndefined();
  expect(r.back[0].accepted).toBeUndefined();
});
it('does not let versions with conflicting identities seed project evidence', async () => {
  const duplicate = { ...doc('b', '2', 1), family: 'copy' };
  const docs = [{ ...a, family: 'copy' }, duplicate, q];
  const r = await run(docs, new Map([...days, ['b', '2026-01-03']]));
  expect(r.first[0].accepted).toBeUndefined();
});
it('checks availability of project profiles separately from meeting coverage and hides names', async () => {
  const docs = [a, q, b];
  const cards = await buildProjectCards('w', docs, catalog, new Set(), [], encode);
  const idx = await indexDefinitions('w', cards, docs, catalog, encode, true);
  const refs = [
    { meetingId: 'q', scopeId: '0', kind: 'project' },
    { meetingId: 'x', scopeId: '1', kind: 'client' },
  ];
  const gaps = (first: boolean, deny = new Set<string>()) =>
    projectGaps(idx, catalog, days, refs, deny, ['q', 'x', 'y'], first);
  expect(gaps(true)).toMatchObject({
    projects: 1,
    known: 1,
    clientOnly: 1,
    noReference: 1,
    one: 1,
    repeated: 0,
  });
  expect(gaps(false)).toMatchObject({ one: 0, repeated: 1, topThree: 1 });
  expect(gaps(false, new Set(['q:0']))).toMatchObject({ known: 0, noReference: 2 });
  expect(JSON.stringify(gaps(false))).not.toMatch(/江湾|keeper|mn.commitment/);
});
