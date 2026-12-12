import { useEffect, useState } from 'react';
import { meetingNotesApi, type MeetingTodayStats } from '../../../api/meetingNotes';
import type { ViewMeta } from '../../../shared/viewMeta';

type TodayStats = Required<MeetingTodayStats>;
type Run = { state?: string; scope?: { kind?: string; id?: string }; finishedAt?: string | null };

export async function fetchFollowUps(): Promise<TodayStats> {
  const stats = await meetingNotesApi.getTodayStats(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const { commitments, openQuestions, newJudgments, previews, meta } = stats;
  // 旧服务没有拆分逾期和自然周。升级期间避免把旧计数解读为新口径。
  if (meta?.display_state === 'degraded' || !commitments || !openQuestions || !newJudgments || !previews ||
      ![commitments.total, commitments.overdue, commitments.dueThisWeek, openQuestions.total,
        openQuestions.longUnresolved, newJudgments.total].every(n => Number.isInteger(n) && n >= 0) ||
      ![previews.overdue, previews.due, previews.unresolved, previews.judgments].every(Array.isArray)) {
    throw new Error('跟进数据暂时无法加载');
  }
  return { commitments, openQuestions, newJudgments, previews, meta };
}

export async function fetchRecentRuns() {
  const result: { items: Run[]; meta?: ViewMeta } = await meetingNotesApi.listRuns({
    module: 'mn', scopeKind: 'meeting', state: 'succeeded', limit: 50,
  });
  if (!Array.isArray(result.items) || result.meta?.display_state === 'degraded') {
    throw new Error('解析记录暂时无法加载');
  }
  // 服务端按开始时间返回，同一场会议可能先后补跑了多次。
  const meetings = new Map<string, number>();
  for (const run of result.items) {
    const id = run.scope?.id;
    if (run.state !== 'succeeded' || run.scope?.kind !== 'meeting' || !id) continue;
    const time = Date.parse(run.finishedAt ?? '');
    meetings.set(id, Math.max(meetings.get(id) ?? 0, Number.isFinite(time) ? time : 0));
  }
  return Array.from(meetings, ([id, time]) => ({ id, time })).sort((a, b) => b.time - a.time).slice(0, 5);
}

export async function fetchMeetingTitles() {
  const { items, meta } = await meetingNotesApi.listMeetings({ limit: 100 });
  if (meta?.display_state === 'degraded') throw new Error('会议标题暂时无法加载');
  const titles = new Map<string, string>();
  for (const item of items) {
    if (item.id && typeof item.title === 'string' && item.title.trim()) titles.set(item.id, item.title.trim());
  }
  return titles;
}

type LoadState<T> = { status: 'loading' | 'error'; data?: undefined } | { status: 'ready'; data: T };

// 三个读请求独立呈现和重试，标题和统计都不会阻塞会议直达。
export function useTodaySection<T>(load: () => Promise<T>) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<LoadState<T>>({ status: 'loading' });
  useEffect(() => {
    let active = true;
    setState({ status: 'loading' });
    load().then(
      data => { if (active) setState({ status: 'ready', data }); },
      () => { if (active) setState({ status: 'error' }); },
    );
    return () => { active = false; };
  }, [load, attempt]);
  return { ...state, retry: () => setAttempt(n => n + 1) };
}

export function useLocalDay() {
  const [date, setDate] = useState(() => new Date());
  useEffect(() => {
    const tomorrow = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
    const timer = setTimeout(() => setDate(new Date()), Math.max(1, tomorrow.getTime() - Date.now()));
    return () => clearTimeout(timer);
  }, [date]);
  return date;
}
