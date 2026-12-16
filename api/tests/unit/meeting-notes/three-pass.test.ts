import { expect, it, vi } from 'vitest';
import { comparePasses, intersect } from '../../../scripts/knowledge/meeting-three-pass.js';
it('reports unanimous, split, missing and common lower-ranked candidates separately', () => {
  expect(intersect([['a'], ['a'], ['a']])).toMatchObject({
    unanimous: ['a'],
    majority: ['a'],
    split: [],
    commonOnly: [],
  });
  expect(intersect([['a'], ['b'], ['a']])).toMatchObject({
    unanimous: [],
    majority: ['a'],
    split: ['a'],
    commonOnly: [],
  });
  expect(intersect([['a', 'a'], ['b'], []])).toMatchObject({ majority: [], commonOnly: [] });
  expect(
    intersect([
      ['a', 'c'],
      ['b', 'c'],
      ['x', 'c'],
    ]),
  ).toMatchObject({ majority: [], commonOnly: ['c'] });
  expect(
    intersect([
      ['a', 'c', 'd'],
      ['b', 'c', 'd'],
      ['x', 'c', 'd'],
    ]).commonOnly,
  ).toEqual([]);
  expect(intersect([['a', 'b', 'c', 'e'], ['e'], ['x', 'e']]).commonOnly).toEqual([]);
  expect(intersect([['a'], [], ['a']])).toMatchObject({ unanimous: [], majority: ['a'], commonOnly: [] });
});
const doc = {
  id: 'a',
  workspace: 'w',
  family: 'f',
  when: '1',
  title: '标题信息',
  goals: ['核心目标'],
  text: '蓝岭物流处理原始发言与仓库运输。',
  nodes: [{ key: 'k', kind: 'mn.commitment', sourceText: '提交清单给蓝岭物流', text: '不能使用的附注' }],
  links: new Set<string>(),
};
const party = { kind: 'client' as const, status: 'active', id: 'p', name: '蓝岭物流' };
const second = { ...party, id: 'q', name: '运河工厂' };
const ref = { meetingId: 'a', scopeId: 'p', kind: 'client' };
const encode = async (xs: string[]) => xs.map((x) => (x.includes('蓝岭物流') ? [[1, 0]] : x ? [[0, 1]] : []));
it('keeps inputs disjoint and does not expose history, other workspaces or raw text in statistics', async () => {
  const judge = vi.fn(encode);
  const r = await comparePasses(
    'w',
    [doc, { ...doc, workspace: 'other', text: '外部数据' }],
    [party, second],
    new Set(),
    [],
    [ref],
    ['a'],
    judge,
  );
  const inputs = judge.mock.calls.flatMap(([items]) => items);
  expect(inputs.some((t) => t.includes('核心目标') && !t.includes('清单') && !t.includes('发言'))).toBe(true);
  expect(inputs.some((t) => t.includes('清单') && !t.includes('发言') && !t.includes('标题'))).toBe(true);
  expect(inputs.some((t) => t.includes('发言') && !t.includes('目标') && !t.includes('清单'))).toBe(true);
  expect(JSON.stringify(inputs)).not.toMatch(/附注|外部数据/);
  expect(r.all.majority.client).toMatchObject({ hit: 1, different: 0, unknown: 0 });
  expect(r.all.unanimous.offered).toBe(0);
  expect(JSON.stringify(r)).not.toMatch(/发言|目标|蓝岭/);
});
it('counts missing views as abstentions and banned labels as unavailable', async () => {
  const r = await comparePasses(
    'w',
    [{ ...doc, nodes: [], title: '', goals: [] }],
    [party],
    new Set(),
    [],
    [],
    [],
    encode,
  );
  expect(r.all.majority.offered).toBe(0);
  expect(r.all.raw.client.unknown).toBe(1);
  expect(
    (await comparePasses('w', [doc], [party], new Set(['a:p']), [], [ref], [], encode)).all.pool.offered,
  ).toBe(0);
});

it('uses raw evidence as an anchor and keeps a second choice from overruling it', () => {
  expect(
    intersect([
      ['b', 'a'],
      ['b', 'c'],
      ['a', 'b'],
    ]),
  ).toMatchObject({ majority: ['b'], supportedRaw: ['a'], doubleRaw: [] });
  expect(intersect([['b', 'a'], ['c', 'a'], ['a']])).toMatchObject({ supportedRaw: ['a'], doubleRaw: ['a'] });
  expect(intersect([[], ['c', 'a'], ['a']])).toMatchObject({ supportedRaw: ['a'], doubleRaw: [] });
  expect(intersect([['a'], ['a'], []])).toMatchObject({ supportedRaw: [], doubleRaw: [] });
});

it('evaluates broader candidate recall without promoting the fourth choice to a vote', () => {
  const lists = [
    ['a', 'b', 'c', 'target'],
    ['d', 'e', 'f', 'target'],
    ['g', 'h', 'i', 'target'],
  ];
  const result = intersect(lists);
  expect(result.commonOnly).toEqual([]);
  expect(result.pool).not.toContain('target');
  expect(result.five).toContain('target');
  expect(result.five.filter((t) => t === 'target')).toHaveLength(1);
});

it('keeps ambiguous active IDs in semantic retrieval only and reports the structural blind spot', async () => {
  const generic = { ...party, name: '平台', description: '蓝岭物流业务' };
  const compare = (status = 'active', deny: string[] = []) =>
    comparePasses('w', [doc], [{ ...generic, status }, second], new Set(deny), [], [ref], [], encode);
  const r = await compare();
  expect(r.all.pool.hit).toBe(0);
  expect(r.all.catalogPool.hit).toBe(1);
  expect(r.all.pool.inaccessible).toBe(1);
  expect(r.all.catalogPool.inaccessible).toBe(0);
  expect(r.all.reviewed.offered).toBe(0);
  expect((await compare('blocked')).all.catalogPool.hit).toBe(0);
  expect((await compare('active', ['a:p'])).all.catalogPool.hit).toBe(0);
});
it('keeps project and client IDs separate even when both use a homonym', async () => {
  const same = { ...party, id: 'q', kind: 'project' as const };
  const r = await comparePasses('w', [doc], [party, same], new Set(), [], [ref], [], encode);
  expect(r.all.catalogPool.project.unknown).toBe(1);
  expect(r.all.catalogPool.client.hit).toBe(1);
  expect(r.all.reviewed.offered).toBe(0);
});

it('compares one strongest assignment across types without granting ties to projects', async () => {
  const catalog = [
    party,
    second,
    { ...party, id: 'p1', kind: 'project' as const, name: '车间改造' },
    { ...second, id: 'p2', kind: 'project' as const, name: '园区搬迁' },
  ];
  const r = await comparePasses('w', [doc], catalog, new Set(), [], [ref], [], encode);
  expect(r.all.single.client.hit).toBe(1);
  expect(r.all.single.project.offered).toBe(0);
  const tied = await comparePasses(
    'w',
    [doc],
    [party, { ...party, id: 'p1', kind: 'project' }],
    new Set(),
    [],
    [ref],
    [],
    encode,
  );
  expect(tied.all.single.offered).toBe(0);
});

it('reports gains and losses against the same majority decisions, including unsupported types', async () => {
  const r = await comparePasses('w', [doc], [party, second], new Set(), [], [ref], [], encode);
  const movement = r.all.contest.againstMajority;
  expect(r.all.contest.hit - r.all.majority.hit).toBe(movement.gained - movement.lost);
  expect(movement.retained + movement.lost).toBe(r.all.majority.hit);
});
