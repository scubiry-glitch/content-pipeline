import { it, expect } from 'vitest';
import { refine, proposalFor } from '../../../src/modules/content-library/storylines/angleFeedback.js';
import type { Angle } from '../../../src/modules/content-library/storylines/angles.js';
const matches = [1, 2, 3].map((i) => ({
  from: 'decision:' + i,
  key: 'l' + i,
  label: '阶段' + i,
  session: i,
  text: '设备验收' + i,
  citation: { meetingId: 'm' + i, turn: i },
}));
const a: Angle = {
  kind: 'business',
  id: 'x',
  title: '设备验收',
  count: 3,
  version: 'v',
  recommended: true,
  matches,
};
it('意见只选择已展示的事实，可恢复旧事实，新增事实继续生长', () => {
  const change = proposalFor(
    a,
    a,
    JSON.stringify({ title: '验收进度', question: '验收如何？', reason: '保留现场验收', keep: [1, 3] }),
  );
  expect(change.removed).toEqual([2]);
  const next = refine(
    { ...a, matches: [...matches, { ...matches[0], from: 'decision:4', session: 4 }] },
    change.edit,
  );
  expect(next.matches.map((m) => m.from)).toEqual(['decision:1', 'decision:3', 'decision:4']);
  expect(
    proposalFor(
      a,
      refine(a, change.edit),
      JSON.stringify({ title: '所有验收', question: '验收如何？', reason: '恢复', keep: [1, 2, 3] }),
    ).added,
  ).toEqual([2]);
});
it('拒绝越界、重复、空集合和模型新增的事实字段', () => {
  for (const data of [
    { keep: [0] },
    { keep: [4] },
    { keep: [1, 1] },
    { keep: [] },
    { keep: [1], text: '模型虚构' },
  ])
    expect(() =>
      proposalFor(a, a, JSON.stringify({ title: '设备', question: '问题？', reason: '说明', ...data })),
    ).toThrow();
});
