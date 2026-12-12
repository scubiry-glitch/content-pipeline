import { useEffect, useState } from 'react';
import { meetingNotesApi, type MeetingTodayStats } from '../../../api/meetingNotes';

type TodayStats = Required<MeetingTodayStats>;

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

export async function fetchRecentMeetings() {
  const { items, meta } = await meetingNotesApi.getRecentMeetings();
  if (!Array.isArray(items) || meta?.display_state === 'degraded') {
    throw new Error('解析记录暂时无法加载');
  }
  return items.map(({ id, title, finishedAt }) => ({
    id, title: title?.trim() || '查看会议纪要', time: Date.parse(finishedAt),
  }));
}

type LoadState<T> = { status: 'loading' | 'error'; data?: undefined } | { status: 'ready'; data: T };

// 跟进和最近会议独立呈现和重试，不互相阻塞。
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
