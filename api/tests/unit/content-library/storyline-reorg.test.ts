/** ADR-006 阶段 2a：故事线重整——成员快照与差异（纯函数） */
import { describe, it, expect } from 'vitest';
import {
  diffMembership,
  memberReason,
  snapshotFromProjection,
  summarizeEvents,
  type MembershipRow,
} from '../../../src/modules/content-library/storylines/reorg.js';

type Kind = MembershipRow['kind'];
const row = (lineKey: string, lineLabel: string, id: string, reason = 'rule', kind: Kind = 'meeting_question'): MembershipRow => ({
  lineKey, lineLabel, kind, id, reason,
});
const pick = (events: ReturnType<typeof diffMembership>, event: string) => events.filter((e) => e.event === event);

describe('memberReason：成员为什么在线上', () => {
  it('规则路由 / 聚合 / 人工纳入 / 问题主题', () => {
    expect(memberReason({ origins: ['route:abc'], memberIds: ['1'] })).toBe('rule');
    expect(memberReason({ origins: ['agg:abc'], memberIds: ['1'] })).toBe('aggregation');
    expect(memberReason({ origins: [], memberIds: [] })).toBe('manual_include');
    expect(memberReason({ origins: ['question-topic:t1', 'agg:x'], memberIds: ['1'] })).toBe('question_topic');
  });
  it('有人工纳入决定时以人工为准', () => {
    expect(memberReason({ origins: ['route:abc'], memberIds: ['1'] }, true)).toBe('manual_include');
  });
});

describe('snapshotFromProjection', () => {
  it('展开每条线的成员，同线同成员去重', () => {
    const rows = snapshotFromProjection(
      [
        {
          key: 'route:a', label: '贵阳旅居',
          members: [
            { kind: 'meeting_question', id: 'q1', origins: ['route:a'], memberIds: ['m1'] },
            { kind: 'meeting_question', id: 'q1', origins: ['route:a'], memberIds: ['m1'] },
            { kind: 'document', id: 'd1', origins: [], memberIds: [] },
          ],
        },
      ],
      [{ key: 'route:a', kind: 'document', id: 'd1', included: true }],
    );
    expect(rows).toEqual([
      { lineKey: 'route:a', lineLabel: '贵阳旅居', kind: 'document', id: 'd1', reason: 'manual_include' },
      { lineKey: 'route:a', lineLabel: '贵阳旅居', kind: 'meeting_question', id: 'q1', reason: 'rule' },
    ]);
  });
});

describe('diffMembership', () => {
  it('无变化 → 无事件', () => {
    const snap = [row('route:a', 'A', 'q1'), row('route:a', 'A', 'q2')];
    expect(diffMembership(snap, snap.map((r) => ({ ...r })), [])).toEqual([]);
  });

  it('成员加入与离开（离开原因：未再匹配）', () => {
    const prev = [row('route:a', 'A', 'q1'), row('route:a', 'A', 'q2')];
    const next = [row('route:a', 'A', 'q1'), row('route:a', 'A', 'q3', 'aggregation')];
    const events = diffMembership(prev, next, []);
    expect(pick(events, 'member_joined')).toEqual([
      expect.objectContaining({ lineKey: 'route:a', id: 'q3', reason: 'aggregation' }),
    ]);
    expect(pick(events, 'member_left')).toEqual([
      expect.objectContaining({ lineKey: 'route:a', id: 'q2', reason: 'unmatched' }),
    ]);
  });

  it('人工移出的成员，离开原因记为 manual_exclude', () => {
    const prev = [row('route:a', 'A', 'q1'), row('route:a', 'A', 'q2')];
    const next = [row('route:a', 'A', 'q1')];
    const events = diffMembership(prev, next, [{ key: 'route:a', kind: 'meeting_question', id: 'q2', included: false }]);
    expect(pick(events, 'member_left')).toEqual([expect.objectContaining({ id: 'q2', reason: 'manual_exclude' })]);
  });

  it('同一成员从一条线到另一条线 → 记为移动而不是一进一出', () => {
    const prev = [row('route:a', 'A', 'q1'), row('route:b', 'B', 'q9')];
    const next = [row('route:b', 'B', 'q1'), row('route:b', 'B', 'q9')];
    const events = diffMembership(prev, next, []);
    expect(pick(events, 'member_joined')).toEqual([]);
    expect(pick(events, 'member_left')).toEqual([]);
    expect(pick(events, 'member_moved')).toEqual([
      expect.objectContaining({ id: 'q1', lineKey: 'route:b', fromLineKey: 'route:a', fromLineLabel: 'A', reason: 'rerouted' }),
    ]);
    // A 线没成员了 → 线消失
    expect(pick(events, 'line_removed')).toEqual([expect.objectContaining({ lineKey: 'route:a', reason: 'gone' })]);
  });

  it('新线与消失的线', () => {
    const prev = [row('agg:old', '旧线', 'q1')];
    const next = [row('agg:new', '新线', 'q2')];
    const events = diffMembership(prev, next, []);
    expect(pick(events, 'line_added')).toEqual([expect.objectContaining({ lineKey: 'agg:new', lineLabel: '新线', reason: 'new' })]);
    expect(pick(events, 'line_removed')).toEqual([expect.objectContaining({ lineKey: 'agg:old', reason: 'gone' })]);
    expect(pick(events, 'member_left')).toEqual([expect.objectContaining({ id: 'q1', reason: 'line_gone' })]);
    expect(pick(events, 'member_joined')).toEqual([expect.objectContaining({ id: 'q2', reason: 'rule' })]);
  });

  it('线超过阈值按维度拆分：父线消失、子线出现，都标 split；成员移动标 split', () => {
    const prev = [row('route:p', '南京保租房', 'q1'), row('route:p', '南京保租房', 'q2'), row('route:p', '南京保租房', 'q3')];
    const next = [
      row('agg:p-a', '南京保租房 · 江苏银行', 'q1'),
      row('agg:p-b', '南京保租房 · 南京银行', 'q2'),
      row('agg:p-r', '南京保租房', 'q3'),
    ];
    const events = diffMembership(prev, next, []);
    expect(pick(events, 'line_removed')).toEqual([
      expect.objectContaining({ lineKey: 'route:p', reason: 'split' }),
    ]);
    expect(pick(events, 'line_added').map((e) => [e.lineKey, e.reason, e.fromLineKey])).toEqual([
      ['agg:p-a', 'split', 'route:p'],
      ['agg:p-b', 'split', 'route:p'],
      ['agg:p-r', 'split', 'route:p'],
    ]);
    expect(pick(events, 'member_moved').map((e) => [e.id, e.reason])).toEqual([
      ['q1', 'split'],
      ['q2', 'split'],
      ['q3', 'split'],
    ]);
    expect(pick(events, 'member_left')).toEqual([]);
    expect(pick(events, 'member_joined')).toEqual([]);
  });

  it('子线收拢回一条线 → regrouped', () => {
    const prev = [row('agg:p-a', 'X · 甲', 'q1'), row('agg:p-r', 'X', 'q2')];
    const next = [row('route:p', 'X', 'q1'), row('route:p', 'X', 'q2')];
    const events = diffMembership(prev, next, []);
    expect(pick(events, 'line_added')).toEqual([expect.objectContaining({ lineKey: 'route:p', reason: 'regrouped' })]);
    expect(pick(events, 'line_removed').map((e) => e.reason)).toEqual(['regrouped', 'regrouped']);
    expect(pick(events, 'member_moved').map((e) => e.reason)).toEqual(['regrouped', 'regrouped']);
  });

  it('多维度成员拆分后同时进两条子线：一次移动 + 一次加入，都标 split', () => {
    const prev = [row('route:p', 'P', 'q1')];
    const next = [row('agg:a', 'P · 甲', 'q1'), row('agg:b', 'P · 乙', 'q1')];
    const events = diffMembership(prev, next, []);
    expect(pick(events, 'member_moved')).toEqual([expect.objectContaining({ id: 'q1', lineKey: 'agg:a', reason: 'split' })]);
    expect(pick(events, 'member_joined')).toEqual([expect.objectContaining({ id: 'q1', lineKey: 'agg:b', reason: 'split' })]);
  });

  it('不同类型的同 id 成员互不混淆', () => {
    const prev = [row('route:a', 'A', 'x1', 'rule', 'document')];
    const next = [row('route:a', 'A', 'x1', 'rule', 'discussion')];
    const events = diffMembership(prev, next, []);
    expect(pick(events, 'member_left')).toEqual([expect.objectContaining({ kind: 'document' })]);
    expect(pick(events, 'member_joined')).toEqual([expect.objectContaining({ kind: 'discussion' })]);
  });

  it('线改名但 key 不变：不产生线事件', () => {
    const prev = [row('route:a', '旧名', 'q1')];
    const next = [row('route:a', '新名', 'q1')];
    expect(diffMembership(prev, next, [])).toEqual([]);
  });
});

describe('summarizeEvents', () => {
  it('按事件类型计数', () => {
    const prev = [row('route:a', 'A', 'q1'), row('route:a', 'A', 'q2')];
    const next = [row('route:a', 'A', 'q1'), row('agg:n', 'N', 'q2'), row('agg:n', 'N', 'q3')];
    expect(summarizeEvents(diffMembership(prev, next, []))).toEqual({
      linesAdded: 1, linesRemoved: 0, joined: 1, left: 0, moved: 1,
    });
  });
});
