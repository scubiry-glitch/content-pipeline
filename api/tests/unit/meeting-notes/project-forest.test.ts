import { it, expect } from 'vitest';
import { buildProjectCards } from '../../../scripts/knowledge/scope/projectCards.js';
import { indexDefinitions } from '../../../scripts/knowledge/scope/projectDefinitions.js';
import { projectForest } from '../../../experiments/scope/models/projectForest.js';
const catalog = ['青岚改造', '北川扩建'].map((name, i) => ({
  id: String(i),
  name,
  kind: 'project' as const,
  status: 'active',
  createdAt: '0',
}));
const encode = async (xs: string[]) => xs.map(() => [[1]]);
function doc(id: string, p = -1, when = id, job = '完成') {
  const name = catalog[p]?.name ?? '';
  const goal = name + '保障水泵运行稳定';
  const work = name + job + '泵站阀门压力测试报告';
  return {
    id,
    when,
    workspace: 'w',
    title: name + '专题会议',
    goals: [goal],
    text: [goal, work, id].join('。'),
    links: new Set<string>(),
    nodes: [{ kind: 'mn.commitment', key: id + 'n', actor: 'engineer', sourceText: work, text: work }],
  };
}
const a = doc('1', 0, '1', '准备'),
  b = doc('2', 0, '2', '提交'),
  q = doc('3'),
  c = doc('4', 1, '4', '查收');
const seeds = [
  { meeting: '1', scope: '0', key: '1n' },
  { meeting: '2', scope: '0', key: '2n' },
];
async function run(
  docs: Parameters<typeof buildProjectCards>[1] = [a, b, q],
  identity = seeds,
  excluded: string[] = [],
  scopes = catalog,
  workspace = 'w',
) {
  const deny = new Set(excluded);
  const cards = await buildProjectCards('w', docs, scopes, deny, [], encode);
  const index = await indexDefinitions('w', cards, docs, scopes, encode, true);
  return projectForest(workspace, index, scopes, deny, identity);
}
it('uses two independent meetings for a hidden name and retains the supporting actions', async () => {
  const x = (await run()).predict('3', true);
  expect(x.accepted).toBe('0');
  expect(x.support.sort()).toEqual(['1', '2']);
  expect(x.paths[0]).toMatchObject({ current: '3n' });
});
it('does not borrow a project from another topic or from ambiguous references', async () => {
  const wrong = seeds.map((s) => ({ ...s, key: 'unrelated' }));
  expect((await run([a, b, q], wrong)).predict('3', true).accepted).toBeUndefined();
  expect(
    (await run([a, b, q, c], [...seeds, { meeting: '4', key: '4n', scope: '1' }])).predict('3', false)
      .accepted,
  ).toBeUndefined();
});
it('hides later and tied ingestions, same-family copies, exclusions and scopes not yet created', async () => {
  for (const model of [
    await run([a, { ...b, when: '3' }, q]),
    await run([a, { ...b, when: '5' }, q]),
    await run([{ ...a, family: 'same' }, { ...b, family: 'same' }, q]),
    await run([a, b, q], seeds, ['3:0']),
    await run([a, b, q], seeds, ['1:0']),
    await run(
      [a, b, q],
      seeds,
      [],
      catalog.map((s) => ({ ...s, createdAt: '3' })),
    ),
  ])
    expect(model.predict('3', true).accepted).toBeUndefined();
  expect((await run([a, { ...b, when: '5' }, q])).predict('3', false).accepted).toBe('0');
  await expect(run(undefined, undefined, [], undefined, 'x')).rejects.toThrow(/workspace/);
});
it('retains the same anonymous work group even when every project identity is hidden', async () => {
  const model = await run();
  const hidden = await run(
    [a, b, q],
    [],
    [],
    catalog.map((t) => ({ ...t, status: 'blocked' })),
  );
  expect(model.groups).toHaveLength(1);
  expect(model.groups[0].nodes).toHaveLength(3);
  expect(hidden.groups).toEqual(model.groups);
  expect(hidden.predict('3', false).accepted).toBeUndefined();
});
it('counts work groups independently of repeated action paths and evaluates incomplete and mixed labels separately', async () => {
  const { blindReport } = await import('../../../experiments/scope/meeting-forest.js');
  const { groups } = await run();
  const refs = ['1', '2', '3'].map((meetingId) => ({ meetingId, kind: 'project', scopeId: '0' }));
  const report = blindReport([...groups, ...groups], ['1', '2', '3'], refs, new Set());
  expect(report.triples).toMatchObject({ groups: 1, consistent: 1, mixed: 0, partial: 0 });
  expect(
    blindReport(groups, ['3'], [...refs.slice(0, 2), { ...refs[2], scopeId: '1' }], new Set()).triples.mixed,
  ).toBe(1);
  expect(blindReport(groups, ['3'], refs, new Set(['1:0'])).triples.partial).toBe(1);
  expect(JSON.stringify(report)).not.toMatch(/engineer|测试|青岚|3n/);
});
it('does not reuse one meeting as two votes across distinct work paths', async () => {
  const two = [a, q].map((d) => ({
    ...d,
    text: d.text + '。落实水泵电机图纸复核。',
    nodes: [...d.nodes, { ...d.nodes[0], key: d.id + 'b', sourceText: '落实水泵电机图纸复核' }],
  }));
  const model = await run(two, [...seeds, { meeting: '1', key: '1b', scope: '0' }]);
  expect(model.predict('3', false).accepted).toBeUndefined();
});
it('follows an unlabelled intermediary only if it has no exclusion on the proposed project', async () => {
  const change = (d: ReturnType<typeof doc>, value: string) => ({
    ...d,
    text: d.text.replace(d.nodes[0].text, value),
    nodes: [{ ...d.nodes[0], text: value, sourceText: value }],
  });
  const docs = [
    change(a, '青岚改造准备泵站阀门压力测试报告'),
    change(doc('2'), '提交泵站阀门压力测试报告和高压电缆绝缘清单'),
    change(q, '复核高压电缆绝缘清单'),
  ];
  const infer = async (deny: string[]) => (await run(docs, [seeds[0]], deny)).predict('3', true);
  const prediction = await infer([]);
  expect(prediction.paths.some((p) => p.steps === 2 && p.direct)).toBe(true);
  expect(prediction.grounded).toBe('0');
  expect(prediction.accepted).toBeUndefined();
  expect((await infer(['2:0'])).grounded).toBeUndefined();
});
it('does not give conflicting versions of a verified source an identity vote', async () => {
  const same = [{ ...a, family: 'copy' }, b, q, { ...c, family: 'copy', when: '1' }];
  const prediction = (await run(same, [...seeds, { meeting: '4', scope: '1', key: '4n' }])).predict(
    '3',
    false,
  );
  expect(prediction.accepted).toBeUndefined();
});
it('does not turn a hidden work group into coverage or use a query reference to make its prediction', async () => {
  const { forestReplay } = await import('../../../experiments/scope/meeting-forest.js');
  const docs = [a, b, q];
  const cards = await buildProjectCards('w', docs, catalog, new Set(), [], encode);
  const index = await indexDefinitions('w', cards, docs, catalog, encode, true);
  const evaluate = (project: string, seedsForRun: typeof seeds) => {
    const report = forestReplay(
      'w',
      index,
      catalog,
      new Set(),
      seedsForRun,
      [{ kind: 'project', scopeId: project, meetingId: '3' }],
      (_first, _ids, choices) => ({ covered: choices.length }),
    );
    return report(['3'], true, new Set(['3']), []);
  };
  expect(evaluate('0', seeds)).toMatchObject({ covered: 1, accepted: { hit: 1 } });
  expect(evaluate('1', seeds)).toMatchObject({ covered: 1, accepted: { conflict: 1 } });
  expect(evaluate('0', [])).toMatchObject({ covered: 0, accepted: { hit: 0 } });
  expect(JSON.stringify(evaluate('0', seeds))).not.toMatch(/泵站|engineer|青岚|3n/);
});
it('keeps the arrival graph unchanged when a later record would tie the shortlist', async () => {
  const before = (await run()).predict('3', true);
  const after = (await run([a, b, q, c])).predict('3', true);
  expect(after).toEqual(before);
});
