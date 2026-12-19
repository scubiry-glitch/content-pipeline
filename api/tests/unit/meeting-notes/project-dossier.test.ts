import { it, expect } from 'vitest';
import { buildProjectCards } from '../../../scripts/knowledge/scope/projectCards.js';
import { indexDefinitions } from '../../../scripts/knowledge/scope/projectDefinitions.js';
import { compileDossiers, reviewCriteria } from '../../../experiments/scope/models/projectDossier.js';

const scopes = ['东湖一期', '南山管网', '云港市政'].map((name, i) => ({
  id: String(i),
  kind: i === 2 ? ('client' as const) : ('project' as const),
  name,
  createdAt: '0',
  status: 'active',
  description: '工程资料',
}));
const encode = async (xs: string[]) => xs.map((t) => [t.includes('泵站') ? [1, 0] : [0, 1]]);
function doc(id: string, p = -1, when = '1', item = '泵站') {
  const name = scopes[p]?.name ?? '';
  const goal = name + '完成' + item + '扩容改造';
  const a = name + item + '设备压力测试达到十兆帕才通过验收';
  const b = '整理' + item + '供水管道调试报告';
  return {
    workspace: 'w',
    id,
    when,
    title: name + '更新',
    goals: [goal],
    text: [goal, a, b, '版本' + id].join('。'),
    links: new Set<string>(),
    nodes: [
      { key: id + 'a', text: a, kind: 'mn.decision', sourceText: a, originalAction: true, quote: a },
      { key: id + 'b', text: b, kind: 'mn.commitment', sourceText: b, actor: 'keeper', decision: id + 'a' },
    ],
  };
}
const q = doc('q', -1, '3'),
  a = doc('a', 0),
  b = doc('b', 0, '2'),
  r = doc('r', 1, '1', '公园');
async function setup(
  docs: Parameters<typeof buildProjectCards>[1] = [q, a, b, r],
  catalog = scopes,
  deny = new Set<string>(),
) {
  const cards = await buildProjectCards('w', docs, catalog, deny, [], encode);
  const index = await indexDefinitions('w', cards, docs, catalog, encode, true);
  const criteria = await reviewCriteria('w', docs, index, async (xs, mode) =>
    xs.map(() => (mode === 'criterion' ? 'Y' : 'C')),
  );
  const roles = docs.map((d) => ({
    meeting: d.id,
    scope: '2',
    role: '收' as const,
    key: d.id + 'b',
    statement: 2,
    direct: true,
    terms: ['调试'],
  }));
  return { index, criteria, model: compileDossiers('w', index, docs, catalog, deny, roles, criteria) };
}
it('recovers an unnamed project from independent goal and delivery records with traceable parties and conditions', async () => {
  const { model } = await setup();
  const out = model('q', true);
  expect(out.accepted).toBe('0');
  expect(out.dossiers.get('0')?.sources).toHaveLength(2);
  expect(out.dossiers.get('0')?.sources[0]).toMatchObject({
    meeting: 'a',
    when: '1',
    criteria: ['aa'],
    deliveries: [expect.objectContaining({ key: 'ab', decision: 'aa', clients: ['2'] })],
  });
  expect(out.evidence.some((t) => t.counter === 'r' && t.current === 'qb')).toBe(true);
  expect(out.named).toEqual([]);
});
it('withdraws facts on rebuild and excludes copies, unavailable projects, denied records and conflicting versions', async () => {
  for (const x of [
    await setup([q, a, r]),
    await setup([q, { ...a, family: 'same' }, { ...b, family: 'same' }, r]),
    await setup([q, a, b, r], scopes, new Set(['q:0'])),
    await setup([q, a, b, r], scopes, new Set(['a:0'])),
    await setup(
      [q, a, b, r],
      scopes.map((s) => ({ ...s, createdAt: '3' })),
    ),
    await setup([q, a, b, { ...r, workspace: 'another' }]),
  ])
    expect(x.model('q', true).accepted).toBeUndefined();
});
it('can use later independent evidence only on backfill, and refuses other explicit scopes or tied projects', async () => {
  const { model } = await setup([q, a, { ...b, when: '4' }, r]);
  expect(model('q', true).accepted).toBeUndefined();
  expect(model('q', false).accepted).toBe('0');
  expect((await setup([doc('q', 1, '3'), a, b, r])).model('q', false).accepted).toBeUndefined();
  expect((await setup([q, a, b, doc('r', 1)])).model('q', false).accepted).toBeUndefined();
});
it('uses actual cited decisions for acceptance criteria, with model refusal or missing quote leaving them unknown', async () => {
  const { index } = await setup();
  for (const xs of [
    [{ ...a, text: '无引文' }],
    [{ ...a, workspace: 'x' }],
    [{ ...a, nodes: a.nodes.map((n) => ({ ...n, originalAction: false })) }],
  ]) {
    expect((await reviewCriteria('w', xs, index, async (inputs) => inputs.map(() => 'Y'))).size).toBe(0);
  }
  expect((await reviewCriteria('w', [a], index, async (inputs) => inputs.map(() => 'N'))).size).toBe(0);
  await expect(reviewCriteria('w', [a], index, async () => [])).rejects.toThrow(/count/);
  await expect(reviewCriteria('x', [a], index, async () => [])).rejects.toThrow(/workspace/);
});
it('keeps recipient and acceptance roles distinct, and rejects unsupported decisions', async () => {
  const docs = [q, a, b, r];
  const { index, criteria } = await setup();
  const roles = docs.map((d) => ({
    meeting: d.id,
    scope: '2',
    role: d.id === 'q' ? ('验' as const) : ('收' as const),
    key: d.id + 'b',
    statement: 2,
    direct: true,
    terms: ['调试'],
  }));
  const out = compileDossiers('w', index, docs, scopes, new Set(), roles, criteria)('q', false);
  expect(out.evidence.some((t) => t.client)).toBe(false);
  expect(out.evidence.some((t) => t.linked)).toBe(true);
  const missing = docs.map((d) => ({ ...d, nodes: d.nodes.map((n) => ({ ...n, decision: undefined })) }));
  expect(
    compileDossiers(
      'w',
      index,
      missing,
      scopes,
      new Set(),
      roles,
      criteria,
    )('q', false).evidence.some((t) => t.linked),
  ).toBe(false);
});
it('never treats different acceptance thresholds as the same condition', async () => {
  const alt = doc('q', -1, '3');
  alt.text = alt.text.replace('十兆帕', '五兆帕');
  const node = alt.nodes[0];
  node.sourceText = node.text = node.quote = node.text.replace('十兆帕', '五兆帕');
  expect((await setup([alt, a, b, r])).model('q', true).evidence.some((m) => m.criterion)).toBe(false);
});
it('masks target versions, later conflicts and declined service party evidence', async () => {
  const pair = [{ ...q, family: 'x' }, { ...a, family: 'x' }, b, r];
  expect((await setup(pair)).model('q', false).dossiers.get('0')?.sources).toHaveLength(1);
  const docs = [q, { ...a, family: 'y' }, b, r, { ...doc('late', 1, '4'), family: 'y' }];
  const { model } = await setup(docs, scopes, new Set(['a:2']));
  expect(model('q', true).dossiers.get('0')?.sources[0].deliveries[0].clients).toEqual([]);
  expect(model('q', true).accepted).toBe('0');
  expect(model('q', false).accepted).toBeUndefined();
});
it('reports anonymous net additions and separates unreferenced or conflicting project decisions', async () => {
  const { dossierReport } = await import('../../../experiments/scope/meeting-dossier.js');
  const { model } = await setup();
  const result = model('q', false);
  const measure = (p: string, covered = false) =>
    dossierReport(
      [result],
      ['q'],
      p ? [{ meetingId: 'q', scopeId: p, kind: 'project' }] : [],
      new Set(),
      (_ids, extra) => ({ covered: covered ? 1 : extra.length }),
    );
  expect(measure('0').accepted).toMatchObject({ hit: 1, unnamedHit: 1 });
  expect(measure('1').accepted.conflict).toBe(1);
  expect(measure('').accepted.unknown).toBe(1);
  expect(measure('0', true).accepted.hit).toBe(0);
  expect(JSON.stringify(measure('0'))).not.toMatch(/工程资料|东湖|泵站|keeper/);
});
it('requires the condition to survive a second assessment without the decision summary', async () => {
  const { index } = await setup();
  const seen: unknown[] = [];
  const set = await reviewCriteria('w', [a], index, async (inputs, role) => {
    seen.push(...inputs);
    return inputs.map(() => (role === 'criterion' || !role ? 'Y' : 'N'));
  });
  expect(set.size).toBe(0);
  expect(seen[1]).toEqual({ 原话: a.nodes[0].quote });
});
it('rejects two votes when their source episodes are each closer to a rival than to each other', async () => {
  const docs = [q, a, b, r];
  const { index, criteria } = await setup();
  const divergent = {
    ...index,
    similarity: (x: { meeting: string }, y: { meeting: string }) => {
      if (x.meeting === 'q' || y.meeting === 'q') return x.meeting === 'r' || y.meeting === 'r' ? 0.1 : 0.9;
      return x.meeting === 'r' || y.meeting === 'r' ? 0.8 : 0.2;
    },
  };
  const result = compileDossiers('w', divergent, docs, scopes, new Set(), [], criteria)('q', true);
  expect(result.repeated).toBe('0');
  expect(result.distinct).toBeUndefined();
  expect(result.accepted).toBeUndefined();
});
it('retains mutually distinctive work as a candidate but cannot infer an unnamed project from an owner alone', async () => {
  const docs = [q, a, b, r].map((d) => ({
    ...d,
    nodes: d.nodes.map((n) => ({ ...n, decision: undefined })),
  }));
  const { index, criteria } = await setup(docs);
  const result = compileDossiers('w', index, docs, scopes, new Set(), [], criteria)('q', true);
  expect(result.distinct).toBe('0');
  expect(result.accepted).toBeUndefined();
});
it('audits source provenance after freezing votes, once per independent archive source', async () => {
  const { dossierReport } = await import('../../../experiments/scope/meeting-dossier.js');
  const { model } = await setup();
  const refs = [
    { meetingId: 'a', scopeId: '0', kind: 'project' },
    { meetingId: 'b', scopeId: '1', kind: 'project' },
    { meetingId: 'q', scopeId: '0', kind: 'project' },
  ];
  const result = model('q', false);
  const report = dossierReport(
    [result, { ...result, meeting: 'z' }],
    ['q', 'z'],
    refs,
    new Set(),
    (_ids, extra) => ({ covered: extra.length }),
  );
  expect(report.sources).toMatchObject({ records: 3, hit: 1, conflict: 1, unknown: 1, mixedProjects: 1 });
  expect(report.accepted).toMatchObject({ hit: 1, unknown: 1 });
});
it('limits each source to individually attributed facts without inheriting unproven decision links', async () => {
  const docs = [q, a, b, r];
  const { index, criteria } = await setup();
  const model = compileDossiers(
    'w',
    index,
    docs,
    scopes,
    new Set(),
    [],
    criteria,
    (_id, _scope, key) => key === 'ab' || key === 'ra',
  );
  const row = model('q', false);
  expect(row.dossiers.get('0')?.sources).toHaveLength(1);
  const episode = row.dossiers.get('0')?.sources[0];
  expect(episode?.decisions).toEqual([]);
  expect(episode?.criteria).toEqual([]);
  expect(episode?.deliveries[0].decision).toBeUndefined();
  expect(row.accepted).toBeUndefined();
});
