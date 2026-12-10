// 归并守卫（goal: meeting-merge-view）单测：decideMeetingMerge / meetingNotFoundBody 纯函数判定。
// DB 查询 queryMeetingMerge 由集成层覆盖；这里锁定路由分支语义。
import { describe, expect, it } from 'vitest';
import {
  decideMeetingMerge,
  meetingNotFoundBody,
  type MeetingMergeInfo,
} from '../../../src/modules/meeting-notes/dedupe/meetingMerge.js';

const info = (over: Partial<MeetingMergeInfo> = {}): MeetingMergeInfo => ({
  exists: true,
  hidden: false,
  canonicalMeetingId: null,
  canonicalTitle: null,
  mergeReason: null,
  hasAxisData: false,
  ...over,
});

describe('decideMeetingMerge', () => {
  it('普通会议（无 same_as 登记）→ ok 非副本', () => {
    const d = decideMeetingMerge(info());
    expect(d.status).toBe('ok');
    expect(d.status === 'ok' && d.isDuplicate).toBe(false);
  });

  it('资产不存在 → not_found', () => {
    const d = decideMeetingMerge(info({ exists: false, hidden: false }));
    expect(d.status).toBe('not_found');
    expect(meetingNotFoundBody(d as never).canonicalMeetingId).toBeUndefined();
  });

  it('空壳（is_hidden）→ not_found 且不带正身指引', () => {
    const d = decideMeetingMerge(info({ hidden: true }));
    expect(d.status).toBe('not_found');
  });

  it('无轴数据的 same_as 副本 → merged_redirect（404 + 正身指引）', () => {
    const d = decideMeetingMerge(info({ canonicalMeetingId: 'c25c8509-bc16-4efb-9486-f79173495b41', canonicalTitle: '旅居房源评分标准与落地路径', mergeReason: 'duplicate' }));
    expect(d.status).toBe('merged_redirect');
    if (d.status === 'merged_redirect') {
      expect(d.info.canonicalMeetingId).toBe('c25c8509-bc16-4efb-9486-f79173495b41');
      expect(d.info.canonicalTitle).toBe('旅居房源评分标准与落地路径');
    }
  });

  it('有轴数据的副本 → ok 副本（详情页提示条，不重定向）', () => {
    const d = decideMeetingMerge(info({ canonicalMeetingId: '047e9495-9a67-429f-bdad-1b7f04f0ec88', mergeReason: 'duplicate', hasAxisData: true }));
    expect(d.status).toBe('ok');
    expect(d.status === 'ok' && d.isDuplicate).toBe(true);
  });

  it('缺 reason 时默认 duplicate', () => {
    const d = decideMeetingMerge(info({ canonicalMeetingId: 'c25c8509-bc16-4efb-9486-f79173495b41' }));
    expect(d.status === 'merged_redirect' && d.info.mergeReason).toBe('duplicate');
  });
});

describe('meetingNotFoundBody', () => {
  it('merged_redirect 404 体带 canonicalMeetingId / canonicalTitle / mergeReason', () => {
    const d = decideMeetingMerge(info({ canonicalMeetingId: '0b50e581-a67d-419d-aac9-f89004dfd264', canonicalTitle: '贵阳旅居平台商家入驻与房源评级演示', mergeReason: 'duplicate' }));
    const body = meetingNotFoundBody(d as never);
    expect(body).toMatchObject({
      code: 'MEETING_NOT_FOUND',
      canonicalMeetingId: '0b50e581-a67d-419d-aac9-f89004dfd264',
      canonicalTitle: '贵阳旅居平台商家入驻与房源评级演示',
      mergeReason: 'duplicate',
    });
  });

  it('not_found 404 体不带正身字段', () => {
    const d = decideMeetingMerge(info({ hidden: true }));
    const body = meetingNotFoundBody(d as never);
    expect(body).toEqual({ error: 'Not Found', code: 'MEETING_NOT_FOUND' });
  });
});
