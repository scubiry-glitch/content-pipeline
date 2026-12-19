import { it, expect } from 'vitest';
import {
  material,
  suggestion,
  type PlanItem,
} from '../../../src/modules/content-library/storylines/indexPlan.js';
import {
  prioritize,
  assess,
  studyPacket,
  comparePlans,
  directoryProfile,
} from '../../../src/modules/content-library/views/planQuality.js';
const items: PlanItem[] = Array.from({ length: 110 }, (_, i) => ({
  id: i + 1,
  key: 'internal-' + i,
  title: '交付' + i,
  kind: 'line',
  indexed: i < 2,
  count: 120 - i,
  group: i < 2 ? '交付' : undefined,
}));
it('小而有跨会履约的线优先，三场有待决事项的线其次，数量不足也可入选', () => {
  const facts: any[] = [1, 2, 3].map((i) => ({
    id: 'commitment:' + i,
    kind: 'commitment',
    text: '完成验收',
    state: 'open',
    meetingId: 'm' + i,
    family: 'm' + i,
  }));
  const keys = facts.map((_, i) => JSON.stringify(['meeting_signal', String(i + 1)]));
  const entries = [
    { info: { ...items[109], count: 1 }, keys: keys.slice(0, 1) },
    { info: { ...items[108], count: 3 }, keys },
  ];
  const families = new Map([...facts.map((f) => [f.family, f.family] as const), ['m4', 'm4']]);
  prioritize(entries, {
    tracks: [{ facts }],
    families,
    edges: [
      {
        to: 'commitment:1',
        cross: true,
        meetingId: 'm4',
        turn: 2,
        status: 'active',
        at: '2025-03-05',
        rel: 'completes',
      },
    ],
  } as any);
  expect(entries[0].info).toMatchObject({ focus: 'change', change: 'completes', focusEvidence: '完成验收' });
  prioritize([entries[1]], { tracks: [{ facts }], families, edges: [] } as any);
  expect(entries[1].info.focus).toBe('ongoing');
  const packet = material([...items.slice(0, 108), ...entries.map((e) => e.info)], []);
  expect(packet.details.map((i) => i.id)).toEqual(expect.arrayContaining([109, 110]));
  expect(packet.titles).toHaveLength(10);
  expect(directoryProfile(items)).toMatchObject({ indexed: 2, groups: 1 });
});
it('逐项核对零新增、重复创建、项目冲突，个人观察不被归属约束', () => {
  const source = (keys: string[], projects: string[]) => ({ keys, projects });
  const a = source(['a'], ['A']),
    b = source(['b'], ['B']);
  expect(assess('merge', [a], a, 0, []).join()).toContain('没有新增');
  expect(assess('merge', [a, b], a, 1, []).join()).toContain('项目');
  expect(assess('create', [a, b], undefined, 2, []).join()).toContain('项目');
  expect(assess('create', [a], undefined, 1, [a]).join()).toContain('覆盖');
  expect(assess('pin', [a, b], undefined, 2, [])).toEqual([]);
});
it('独立复核按完整动作比较，改目标、组员、拆分条件或目录均不产生共识', () => {
  const op = { mode: 'merge' as const, sources: [1, 2], target: 3 };
  expect(comparePlans([op], [{ ...op, sources: [2, 1], reason: '复核' }])).toEqual(['same']);
  for (const v of [{ target: 4 }, { sources: [1] }])
    expect(comparePlans([op], [{ ...op, ...v }])).toEqual(['different']);
  const split = { mode: 'split' as const, title: '验收', sources: [1], terms: ['设备'] };
  for (const v of [{ terms: ['现场'] }, { group: '其他' }])
    expect(comparePlans([split], [{ ...split, ...v }])).toEqual(['different']);
  expect(comparePlans([op], [{ ...op, sources: [4] }])).toEqual(['single']);
});
it('只补读当前可见来源，不能拿到内部键或选区以外的内容', () => {
  const c = {
    entries: items.map((info) => ({ info, keys: ['a'] })),
    items,
    p: { nodeByKey: new Map([['a', { at: '2026-03-04', title: '到货' }]]) },
  };
  expect(studyPacket(c as any, [3], [4])).toBeUndefined();
  expect(studyPacket(c as any, [], [111])).toBeUndefined();
  expect(studyPacket(c as any, [3], [3])).toEqual([{ id: 3, evidence: [['2026-03-04', '到货']] }]);
  expect(
    suggestion.safeParse({
      operations: [{ mode: 'keep', sources: [3] }],
      question: '继续吗',
      investigate: [3, 3],
    }).success,
  ).toBe(false);
});
it('同一次会议的副本、无锚点的变化和已结束事项不会被提升为跨会重点', () => {
  const keys = ['a', 'b', 'c'].map((id) => JSON.stringify(['meeting_signal', id]));
  const entries = [{ info: { ...items[5] }, keys }];
  const facts = keys.map((k, i) => ({
    kind: 'commitment',
    id: 'commitment:' + JSON.parse(k)[1],
    meetingId: 'm' + i,
    text: '交付',
    state: 'done',
  }));
  const families = new Map([
    ['m0', 'A'],
    ['m1', 'A'],
    ['m2', 'B'],
  ]);
  const edges = [
    {
      to: 'commitment:a',
      cross: true,
      meetingId: 'm1',
      turn: 1,
      status: 'active',
      at: '2026-01-01',
      rel: 'completes',
    },
    {
      to: 'commitment:a',
      cross: true,
      meetingId: 'm2',
      status: 'active',
      at: '2026-01-02',
      rel: 'completes',
    },
  ];
  prioritize(entries, { tracks: [{ facts }], families, edges } as any);
  expect(entries[0].info).toMatchObject({ meetings: 2, focus: 'discussion' });
});
