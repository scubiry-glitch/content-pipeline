import { expect, it } from 'vitest';
import { extendAnchors } from '../../../src/modules/content-library/storylines/extendAnchors.js';
import type { AggregateLine, Evidence } from '../../../src/modules/content-library/storylines/aggregation.js';

const node = (id: string, day: number, parents: string[] = [], project = 'p'): Evidence => ({
  kind: 'meeting_signal',
  signalType: 'decision',
  id,
  meetingId: 'm' + day,
  project,
  at: '2026-01-0' + day,
  scopeIds: [],
  title: id,
  subjects: [],
  predecessors: parents.map((id) => ({ id, rel: 'based_on' })),
});
const line = (key: string, n: Evidence): AggregateLine => ({
  key,
  label: key,
  subjects: ['s'],
  fixed: true,
  topicId: 't',
  members: [{ node: n, origins: [key] }],
});
const seed = node('A', 1);
it('唯一可见的前序可续写正式线，传递到同场落实事项，不改变原始输入', () => {
  const old = line('r', seed);
  const later = node('B', 2, ['A']);
  const next = node('C', 3, ['B']);
  const item = {
    ...node('work', 3),
    kind: 'meeting_signal' as const,
    scopeIds: [],
    signalType: 'commitment' as const,
    decision: 'C',
  };
  const result = extendAnchors([old], [item, next, later]);
  expect(result.lines[0].members.map((m) => m.node.id)).toEqual(['A', 'B', 'C', 'work']);
  expect(old.members).toHaveLength(1);
  expect(result.pending).toHaveLength(0);
});
it('竞争归属、被排除、同场副本、跨项目、逆序、前序不完整均不能推断', () => {
  const test = (rows: AggregateLine[], n: Evidence) => extendAnchors(rows, [n]).pending;
  const a = line('r', seed),
    b = node('B', 2, ['A']);
  expect(test([a, line('s', seed)], b)).toHaveLength(1);
  expect(test([a], node('B', 2, ['A', 'missing']))).toHaveLength(1);
  expect(test([a], node('B', 2, ['A'], 'other'))).toHaveLength(1);
  expect(test([a], node('B', 1, ['A']))).toHaveLength(1);
  expect(test([a], { ...b, at: '2025-12-20' })).toHaveLength(1);
  expect(extendAnchors([a], [b], () => true).pending).toHaveLength(1);
  expect(
    extendAnchors(
      [a],
      [b],
      undefined,
      new Map([
        ['m1', 'x'],
        ['m2', 'x'],
      ]),
    ).pending,
  ).toHaveLength(1);
});

it('G8 只有同项目、唯一且明确的跨会议程可以接续，重名议程和泛指不传播', () => {
  const anchor = { ...seed, agenda: '东桥竣工测量复验', agendaId: 'a' };
  const follow = { ...node('B', 2), agenda: anchor.agenda, agendaId: 'b' };
  const old = line('r', anchor);
  const pending = (n: Evidence) => extendAnchors([old], [n]).pending.length;
  expect(pending(follow)).toBe(0);
  expect(pending({ ...follow, project: 'q' })).toBe(1);
  expect(pending({ ...follow, agendaId: undefined })).toBe(1);
  expect(pending({ ...follow, predecessors: [{ id: 'unknown', rel: 'based_on' }] })).toBe(1);
  expect(extendAnchors([old, line('s', anchor)], [follow]).pending).toHaveLength(1);
  expect(
    extendAnchors([line('r', { ...anchor, agenda: '项目进展' })], [{ ...follow, agenda: '项目进展' }])
      .pending,
  ).toHaveLength(1);
});
