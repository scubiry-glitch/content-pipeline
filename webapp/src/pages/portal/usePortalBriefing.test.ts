import { describe, expect, it } from 'vitest';
import { latestMeetings, meetingDay, mergeSignals } from './usePortalBriefing';

describe('首页最近会议', () => {
  it('按会议发生日排，不被批量补录的旧会议挤掉', () => {
    const items = [
      { id: 'old-a', occurred_at: '2026-11-19', created_at: '2026-12-10T00:55:00Z' },
      { id: 'old-b', occurred_at: '2026-11-17', created_at: '2026-12-10T00:55:00Z' },
      { id: 'new', occurred_at: '2026-12-08', created_at: '2026-12-09T02:33:00Z' },
      { id: 'nodate', created_at: '2026-12-01T00:00:00Z' },
    ];
    expect(latestMeetings(items, 3).map((m) => m.id)).toEqual(['new', 'nodate', 'old-a']);
  });
  it('日期取 occurred_at，其次 date，再次入库日', () => {
    expect(meetingDay({ occurred_at: '2026-12-04T09:00:00+08:00' })).toBe('2026-12-04');
    expect(meetingDay({ date: '2026-12-03' })).toBe('2026-12-03');
    expect(meetingDay({ occurred_at: '未知', created_at: '2026-12-01T00:00:00Z' })).toBe('2026-12-01');
    expect(meetingDay({})).toBeNull();
  });
});

describe('信号入水口混排', () => {
  it('会议与文档按日期倒序，错标到未来的文档不进首页', () => {
    const out = mergeSignals(
      [{ id: 'm1', title: '贵阳旅居演示', date: '2026-12-08', status: 'done' }, { id: 'm2', title: '江苏银行会谈', date: '2026-12-04' }],
      [
        { id: 'd-future', title: 'js housing', at: '2027-01-01T00:00:00Z', lineKeys: [] },
        { id: 'd1', title: '白云区租赁市场报告', at: '2026-12-08T02:00:00Z', lineKeys: ['a', 'b'] },
        { id: 'd2', title: '小红书产品手册', at: '2026-11-27T02:00:00Z' },
      ],
      '2026-12-11',
      4,
    );
    expect(out.map((x) => x.key)).toEqual(['meeting:m1', 'document:d1', 'meeting:m2', 'document:d2']);
    expect(out[1]).toMatchObject({ tag: '文档', note: '已入知识库 · 归入 2 条故事线', href: '/kb/nodes/d1?kind=document' });
    expect(out[3].note).toBe('已入知识库 · 待归属故事线');
  });
});
