import type { MeetingTodayBucket } from '../../../api/meetingNotes';
import { meetingTopicsLink } from '../../../shared/appLinks';

export const followUpLink = (bucket: MeetingTodayBucket) => '/meeting/today?followUp=' + bucket;

export function followUpSourceLink(meetingId: string, bucket: MeetingTodayBucket) {
  return meetingTopicsLink(meetingId) + '&' + new URLSearchParams({ returnTo: followUpLink(bucket) });
}

const destinations = new Map([
  [followUpLink('overdue'), '逾期承诺'],
  [followUpLink('due'), '本周到期'],
  [followUpLink('unresolved'), '长期未决问题'],
  [followUpLink('judgments'), '新增判断'],
]);

// 仅接受由明细页生成的四个完整地址，拒绝额外参数、锚点或重复来源。
export function followUpReturn(params: URLSearchParams) {
  const paths = params.getAll('returnTo');
  if (paths.length !== 1) return null;
  const [to] = paths;
  const label = destinations.get(to);
  return label ? { to, label } : null;
}
