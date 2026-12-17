import { it, expect } from 'vitest';
import { discoverLines } from '../../../src/modules/content-library/storylines/discovery.js';
import type { Evidence } from '../../../src/modules/content-library/storylines/aggregation.js';

function d(n: number, parents: number[] = [], overrides: Partial<Evidence> = {}): Evidence {
  return {
    id: String(n),
    kind: 'meeting_signal',
    signalType: 'decision',
    scopeIds: [],
    subjects: [],
    meetingId: 'm' + n,
    title: ['', '启用东库', '更换探头', '调整保险', '联动验收', '另建机房'][n],
    at: '2026-01-0' + n,
    predecessors: parents.map((id) => ({ id: String(id), rel: 'based_on' })),
    ...overrides,
  } as Evidence;
}
it('同一早期决定派生两个分支，后续共同决策只出现一次，乱序重投身份不变', () => {
  const seq = [d(1), d(2, [1]), d(3, [1]), d(4, [2, 3])];
  const first = discoverLines(seq.slice(0, 2));
  expect(first).toHaveLength(1);
  const lines = discoverLines([...seq, ...seq].reverse());
  expect(lines).toHaveLength(1);
  expect(lines[0].key).toBe(first[0].key);
  expect(lines[0].members.map((m) => m.node.id).sort()).toEqual(['1', '2', '3', '4']);
});
it('缺上游、同场、矛盾项目、不可见端点和循环不造线', () => {
  for (const nodes of [
    [d(1), d(2, [1], { meetingId: 'm1' })],
    [d(1), d(2, [1], { project: 'p' })],
    [d(1), d(2, [1], { projectConflict: true })],
    [d(1), d(2, [1, 5])],
    [d(1, [2]), d(2, [1])],
    [d(1, [2]), d(2, [1]), d(3, [2])],
    [d(1), d(2), d(3, [1, 2])],
  ])
    expect(discoverLines(nodes)).toEqual([]);
});
it('关系只补已成立的线，不把两个独立业务因一条共同决策强行合并', () => {
  const a = d(1, [], { title: '议题：开设设备仓库' }),
    b = d(2, [], { title: '议题：开设设备仓库' });
  const c = d(3, [2]),
    other = d(4),
    join = d(5, [3, 4]);
  const first = discoverLines([a, b])[0];
  const result = discoverLines([a, b, c, other, join]);
  expect(result).toHaveLength(1);
  expect(result[0].key).toBe(first.key);
  expect(result[0].members.map((m) => m.node.id).sort()).toEqual(['1', '2', '3']);
});
it('后到的同名议题不能抢走已经沿明确关系接续的决策', () => {
  const a = d(1),
    b = d(2, [1], { title: '议题：联动验收' }),
    c = d(3, [], { title: '议题：联动验收' });
  const key = discoverLines([a, b])[0].key;
  const after = discoverLines([a, b, c]);
  expect(after.find((l) => l.key === key)?.members.map((m) => m.node.id)).toEqual(['1', '2']);
});
