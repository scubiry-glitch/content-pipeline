import { reviewPacket, verifyReview } from '../../../src/modules/content-library/storylines/readingReview.js';
import { expect, it } from 'vitest';
import { rankReadings } from '../../../src/modules/content-library/storylines/readingQuality.js';
import type { Track } from '../../../src/modules/content-library/storylines/perspectives.js';
import type { BusinessEdge } from '../../../src/modules/meeting-notes/index.js';

const fact = (day: number, text: string, kind = 'decision') => ({
  id: kind + ':' + day,
  kind,
  text,
  meetingId: 'm' + day,
  family: 'm' + day,
  at: '2026-04-0' + day,
  turn: day,
  project: 'p',
  agenda: '东桥联合验收整改',
});
const a = fact(1, '按期验收'),
  b = fact(2, '暂缓验收'),
  c = fact(3, '准备补充报告', 'commitment');
const line = (key: string, ...facts: Track['facts']): Track => ({ key, label: '东桥', lastAt: null, facts });
const edge: BusinessEdge = {
  from: b.id,
  to: a.id,
  meetingId: b.meetingId,
  turn: 4,
  rel: 'supersedes',
  status: 'active',
  cross: true,
  at: b.at,
};
const run = (lines: Track[], edges: BusinessEdge[] = []) => rankReadings(lines, edges, new Map());
it('短线转折优先，索引状态、重投、无关材料和晚到的引用不改变最佳依据', () => {
  const short = line('short', a, b);
  const long = { ...line('long', a, c, ...Array(50).fill(c)), indexed: true };
  const expected = run([short, long], [edge]);
  expect(expected.map((r) => r.key)).toEqual(['short', 'long']);
  expect(expected[0]).toMatchObject({
    rel: 'supersedes',
    before: { text: a.text, turn: 1 },
    after: { text: b.text, turn: 4 },
  });
  expect(run([long, { ...short, indexed: true }], [edge, edge, { ...edge, rel: 'reaffirms' }])).toEqual(
    expected,
  );
  expect(run([short])).toEqual([]);
  expect(run([short], [edge])).toEqual([expected[0]]);
});
it('只有汇报的后续会议也有原话，副本、无效边、同会、被撤销的依据不计', () => {
  const item = line('work', c);
  const report = { ...edge, from: undefined, to: c.id, rel: 'progresses', meetingId: 'm4', at: '2026-04-04' };
  expect(run([item], [report])[0]).toMatchObject({ rel: 'progresses', after: { meetingId: 'm4', turn: 4 } });
  expect(rankReadings([item], [report], new Map([['m4', 'm3']]))).toEqual([]);
  for (const e of [
    { ...edge, status: 'proposed' as const },
    { ...edge, turn: 0 },
    { ...edge, rel: 'reaffirms' },
    { ...edge, cross: false },
  ]) {
    expect(run([line('x', a, b)], [e])).toEqual([]);
  }
  expect(run([line('x', a)], [edge])).toEqual([]);
  expect(run([{ ...item, archived: true }], [report])).toEqual([]);
  expect(run([line('x', a, { ...b, state: 'retracted' })], [edge])).toEqual([]);
});
it('从持续问题中找到新增工作，单靠会次、项目或重述不能入选', () => {
  const q = fact(1, '何时验收', 'question');
  expect(run([line('x', q, b, c)])[0]).toMatchObject({ basis: 'discussion', after: { text: c.text } });
  for (const x of [
    { ...c, project: 'other' },
    { ...c, turn: undefined },
    { ...c, agenda: '其他议程' },
    { ...c, family: a.family },
    { ...c, text: a.text + '。' },
    { ...c, state: 'cancelled' },
  ]) {
    expect(run([line('x', a, x)])).toEqual([]);
  }
  expect(run([line('x', q, b)])).toEqual([]);
  expect(run([line('x', a, b, fact(3, a.text))])).toEqual([]);
});
it('同一跨线变化只推荐一次，不按同名合并独立依据，排序不随输入变化', () => {
  const lines = [
    line('old', a),
    line('new', b),
    line('second', fact(4, '复检通过'), fact(5, '交付报告', 'commitment')),
  ];
  const rows = run(lines, [edge]);
  expect(rows).toHaveLength(2);
  expect(rows).toEqual(run([...lines].reverse(), [edge]));
  expect(rows[0].after.meetingId).toBe('m2');
});

it('模型仅比较本次成对事实，逐项核对前后摘录，禁止编造、重复编号或漏评', () => {
  const rows = run([line('x', a, c)]);
  const packet = reviewPacket(rows);
  expect(JSON.stringify(packet)).not.toContain('meetingId');
  const item = { id: 1, verdict: 'read', before: a.text, after: c.text, reason: '同一验收出现新增交付' };
  const check = (items: unknown[]) => verifyReview(packet, JSON.stringify({ items }));
  expect(check([item])).toEqual([item]);
  for (const items of [
    [],
    [item, item],
    [{ ...item, id: 2 }],
    [{ ...item, after: a.text }],
    [{ ...item, verdict: 'merge' }],
  ])
    expect(check(items)).toBeUndefined();
});

it('已被取代的旧决定只作为可见新决定的直接依据，不能单独长出新线', () => {
  const older = { ...a, state: 'superseded' };
  const evidence = [older];
  expect(rankReadings([line('new', b)], [edge], new Map(), evidence)[0]).toMatchObject({
    key: 'new',
    rel: 'supersedes',
    before: { turn: 1 },
  });
  expect(rankReadings([line('new', b)], [{ ...edge, rel: 'based_on' }], new Map(), evidence)).toEqual([]);
  expect(rankReadings([line('new', b)], [edge], new Map(), [{ ...older, project: 'other' }])).toEqual([]);
});

it('已标为重申的改写不凑第三场，后续新进展可更新阅读依据', () => {
  const again = fact(3, '仍按原方案推进');
  expect(
    run(
      [line('x', a, b, again)],
      [{ ...edge, rel: 'reaffirms', from: again.id, meetingId: again.meetingId, at: again.at }],
    ),
  ).toEqual([]);
  const next = fact(4, '改为分期验收');
  const update = {
    ...edge,
    from: next.id,
    to: b.id,
    rel: 'based_on',
    meetingId: next.meetingId,
    at: next.at,
  };
  expect(run([line('x', a, b, next)], [edge, update])[0].after.meetingId).toBe(next.meetingId);
});
