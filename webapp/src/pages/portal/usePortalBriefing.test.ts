import { describe, expect, it } from 'vitest';
import { latestMeetings, meetingDay } from './usePortalBriefing';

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
