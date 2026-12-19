import { describe, it, expect } from 'vitest';
import {
  operations,
  checkPlan,
  packet,
  type PlanItem,
} from '../../../src/modules/content-library/storylines/indexPlan.js';
const items: PlanItem[] = [1, 2, 3, 4].map((id) => ({
  id,
  key: 'internal-' + id,
  title: '业务' + id,
  count: 3,
  indexed: id < 3,
  kind: id < 3 ? 'line' : 'angle',
}));
describe('索引规划', () => {
  it('提交材料只包含选中项和既有索引，不附带内部标识', () => {
    const send = packet(items, [3]);
    expect(send.map((i) => i.id)).toEqual([1, 2, 3]);
    expect(JSON.stringify(send)).not.toContain('internal-');
  });
  it('拒绝代写字段、重复来源和空拆分', () => {
    for (const change of [
      { mode: 'pin', sources: [1, 1], title: '交付' },
      { mode: 'merge', target: 1, sources: [3], auto: true },
      { mode: 'split', sources: [1], title: '交付', terms: [] },
    ])
      expect(operations.safeParse([change]).success).toBe(false);
  });
  it('禁止模型越过勾选、归并到自身、归并至未入索引项、归并后同时移出', () => {
    expect(checkPlan(items, [{ mode: 'pin', sources: [4], title: '计划' }], [3])).toBe(false);
    expect(checkPlan(items, [{ mode: 'merge', sources: [1], target: 1 }])).toBe(false);
    expect(checkPlan(items, [{ mode: 'merge', sources: [1], target: 4 }])).toBe(false);
    expect(
      checkPlan(items, [
        { mode: 'merge', sources: [3], target: 1 },
        { mode: 'archive', sources: [1] },
      ]),
    ).toBe(false);
  });
  it('拆成两个分支时每个分支都要有明确依据，可以保留对应的横向页签', () => {
    const branch = { mode: 'split' as const, sources: [1], title: '设备', terms: ['设备'], group: '交付' };
    expect(checkPlan(items, [branch, branch])).toBe(false);
    expect(
      checkPlan(items, [
        branch,
        { ...branch, title: '尾款', terms: ['尾款'] },
        { mode: 'pin', sources: [1], title: '整个交付' },
      ]),
    ).toBe(true);
  });
});
import { material } from '../../../src/modules/content-library/storylines/indexPlan.js';
it('超千条的目录保留所有标题与编号，优先展示索引和视角详情，不外发内部键', () => {
  const list = [
    ...items,
    ...Array.from({ length: 1500 }, (_, i) => ({
      id: i + 5,
      kind: 'line' as const,
      key: 'internal-' + i,
      title: '验收'.repeat(36),
      indexed: false,
      count: i + 1,
      example: '材料'.repeat(40),
    })),
  ];
  const result = material(list, []);
  expect(result.details.length + result.titles.length).toBe(list.length);
  expect(result.details.slice(0, 4).map((x) => x.id)).toEqual([1, 2, 3, 4]);
  expect(JSON.stringify(result)).not.toContain('internal-');
  expect(JSON.stringify(result).length).toBeLessThan(106000);
  expect(material(list, [3]).titles).toHaveLength(0);
});
it('拒绝同时声明保持独立又移出，以及互相归并的冲突方案', () => {
  expect(
    checkPlan(items, [
      { mode: 'keep', sources: [1] },
      { mode: 'archive', sources: [1] },
    ]),
  ).toBe(false);
  expect(
    checkPlan(items, [
      { mode: 'merge', sources: [1], target: 2 },
      { mode: 'merge', sources: [2], target: 1 },
    ]),
  ).toBe(false);
});
