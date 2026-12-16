import { it, expect, vi } from 'vitest';
import {
  classifyClients,
  clientTree,
  compareClient,
} from '../../../src/modules/meeting-notes/scope/clientHierarchy.js';
const catalog = ['银行', '临江银行', '雪松银行', '远海科技', '远海物流'].map((name, i) => ({
  name,
  id: String(i),
  status: 'active',
  kind: 'client' as const,
}));
const parents = new Map([
  ['1', '0'],
  ['2', '0'],
  ['4', '3'],
]);
const tree = clientTree(catalog, parents);
const doc = (name = '临江银行') => ({
  workspace: 'w',
  id: 'm',
  when: '2',
  title: name + '库存系统升级',
  goals: [],
  links: new Set<string>(),
  text: '明早给' + name + '开通仓库查询权限。周五给' + name + '提供结算凭证清单。',
  nodes: ['开通仓库查询权限', '提供结算凭证清单'].map((t, i) => ({
    kind: 'mn.commitment',
    key: String(i),
    actor: 'person',
    text: t,
    sourceText: '为' + name + t,
  })),
});
const judge = vi.fn(async (xs: unknown[]) => xs.map(() => 'Y'));
const run = (m = doc(), deny: string[] = [], blocked: string[] = []) =>
  classifyClients('w', [m], catalog, parents, new Set(deny), blocked, judge);
it('compares parent, child, sibling, separate, unlabelled and exact by identity without converting relatives to hits', () => {
  expect(compareClient(tree, '1', ['0'])).toBe('moreSpecific');
  expect(compareClient(tree, '0', ['1'])).toBe('broader');
  expect(compareClient(tree, '1', ['2'])).toBe('sibling');
  expect(compareClient(tree, '1', ['4'])).toBe('outside');
  expect(compareClient(tree, '2', [])).toBe('unknown');
  expect(compareClient(tree, '1', ['0', '1'])).toBe('hit');
});
it('fails closed on cycles, cross-kind, missing and inactive ancestors', () => {
  const bad = clientTree(
    [...catalog, { ...catalog[0], id: '5', status: 'archived' }, { ...catalog[0], id: '6', kind: 'project' }],
    new Map([
      ['0', '1'],
      ['1', '0'],
      ['2', '5'],
      ['3', '6'],
      ['4', 'missing'],
    ]),
  );
  expect(bad.paths.size).toBe(0);
});
it('keeps a named institution separate from a parent category and stores independent statement and action proofs', async () => {
  const result = await run();
  expect(result.rows).toHaveLength(1);
  expect(result.rows[0]).toMatchObject({ meeting: 'm', scope: '1', category: false, supported: true });
  expect(result.rows[0].proofs).toHaveLength(2);
  const generic = await run(doc('银行'));
  expect(generic.rows).toMatchObject([{ scope: '0', category: true }]);
});
it('blocks forbidden paths, hidden children, duplicate sources, vague mentions and foreign evidence', async () => {
  for (const p of [
    run(doc(), ['m:1']),
    run(doc(), ['m:0']),
    run(doc(), [], ['临江银行']),
    run({ ...doc(), workspace: 'z' }),
    run({ ...doc(), text: '以前临江银行只是举例开通仓库查询权限。' }),
    run({ ...doc(), text: '临江银行从此不再参与。' + doc().text }),
    run({ ...doc(), text: '临江银行购买车辆。' }),
  ])
    expect((await p).rows.filter((t) => t.supported)).toEqual([]);
  const single = doc();
  single.title = '';
  single.nodes = [single.nodes[0], { ...single.nodes[0], key: 'other' }];
  expect((await run(single)).rows.some((t) => t.supported)).toBe(false);
});
it('never chooses a child from the parent alone and requires the local verification to agree', async () => {
  const out = await classifyClients('w', [doc()], catalog, parents, new Set(), [], async (xs) =>
    xs.map(() => 'N'),
  );
  expect(out.rows.filter((t) => t.supported)).toEqual([]);
});
it('separates category, direct and prior-role results over the same uncovered meetings and never leaks labels', async () => {
  const { hierarchyReport } = await import('../../../scripts/knowledge/meeting-hierarchy.js');
  const d = doc(),
    other = { ...doc('银行'), id: 'c' };
  const result = await classifyClients('w', [d, other], catalog, parents, new Set(), [], judge);
  const refs = ['m', 'c'].map((meetingId) => ({ meetingId, scopeId: '0', kind: 'client' }));
  const score = (ids: string[], items: { meeting: string }[]) => ({
    total: ids.length,
    covered: new Set(items.map((t) => t.meeting)).size,
  });
  const report = hierarchyReport(result, [], refs, new Set(), ['m', 'c'], score);
  expect(report.gap).toMatchObject({ total: 2, parentOnly: 2 });
  expect(report.strict).toMatchObject({ moreSpecific: 1, hit: 0 });
  expect(report.parent.hit).toBe(1);
  expect(report.after.covered).toBe(1);
  expect(JSON.stringify(report)).not.toMatch(/临江|银行|仓库|person|凭证/);
  expect(hierarchyReport(result, [], refs, new Set(['m:0']), ['m', 'c'], score).after.covered).toBe(0);
});
it('isolates full institutional names blocked by a category, while retaining concrete names and copy safeguards', async () => {
  const { branchAudit } = await import('../../../scripts/knowledge/meeting-hierarchy.js');
  const first = { ...doc('港湾银行'), id: 'a', family: 'a' };
  const second = { ...doc('港湾银行'), id: 'b', family: 'b', text: '补充。' + first.text };
  const claims = ['a', 'b'].map((meetingId) => ({
    workspaceId: 'w',
    meetingId,
    name: '港湾银行',
    sourceId: 'fact',
    kind: 'client' as const,
    entityId: 'entity',
  }));
  const measure = (docs = [first, second], blocked: string[] = []) =>
    branchAudit('w', tree, catalog, docs, claims, blocked);
  expect(measure()).toMatchObject({ mentioned: 1, eligible: 1, repeatedAction: 1 });
  expect(measure([first, { ...second, family: 'a' }]).repeatedAction).toBe(0);
  expect(measure([first, second], ['港湾银行']).eligible).toBe(0);
  expect(measure([{ ...first, workspace: 'z' }, second]).repeatedAction).toBe(0);
  expect(
    branchAudit('w', tree, [...catalog, { ...scopeFixture(), name: '港湾银行' }], [first, second], claims, [])
      .eligible,
  ).toBe(0);
  function scopeFixture() {
    return { ...catalog[1], id: 'other' };
  }
});
