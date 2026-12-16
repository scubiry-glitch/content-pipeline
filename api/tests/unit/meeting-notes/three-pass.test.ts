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
