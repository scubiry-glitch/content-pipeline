import { useEffect, useState } from 'react';
import { meetingNotesApi, type MeetingTodayBucket, type MeetingTodayItem, type MeetingTodayStats } from '../../../api/meetingNotes';
import { useViewCache } from '../../../shared/viewCache';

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
export function useTodaySection<T>(load: () => Promise<T>, cacheKey?: string) {
  const cache = useViewCache();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<LoadState<T>>(() => {
    const hit = cacheKey ? cache?.get<T>(cacheKey) : undefined;
    return hit ? { status: 'ready', data: hit.data } : { status: 'loading' };
  });
  useEffect(() => {
    let active = true;
    const hit = attempt === 0 && cacheKey ? cache?.get<T>(cacheKey) : undefined;
    if (hit) {
      setState({ status: 'ready', data: hit.data });
    } else {
      setState({ status: 'loading' });
    }
    load().then(
      data => {
        if (!active) return;
        if (cacheKey) cache?.set(cacheKey, data);
        setState({ status: 'ready', data });
      },
      () => {
        if (active && !hit) setState({ status: 'error' });
      },
    );
    return () => { active = false; };
  }, [load, attempt, cache, cacheKey]);
  return { ...state, retry: () => setAttempt(n => n + 1) };
}

interface FollowUpListState {
  items: MeetingTodayItem[];
  total?: number;
  refreshed?: boolean;
  status: 'loading' | 'ready' | 'error';
}

// 详情按工作区、自然日和分类重新挂载。分页请求失败时保留前面的条目。
export function useFollowUpList(bucket: MeetingTodayBucket) {
  const [list, setList] = useState<FollowUpListState>({ items: [], status: 'loading' });
  useEffect(() => {
    if (list.status !== 'loading') return;
    const controller = new AbortController();
    const { signal } = controller;
    const offset = list.items.length;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    meetingNotesApi.getTodayFollowUps({ bucket, timeZone, offset, limit: 30 }, signal)
      .then(({ items, total, meta }) => {
        if (signal.aborted) return;
        if (!Array.isArray(items) || !Number.isInteger(total) || total < 0 || meta?.display_state === 'degraded') {
          throw new Error('跟进明细暂时无法加载');
        }
        const merged = list.items.concat(items);
        const overlap = new Set(merged.map(item => item.id)).size !== merged.length;
        // 两次请求之间若发生增删，旧偏移量可能跳过记录。按最新顺序从头获取。
        if (offset && (list.total !== total || overlap || !items.length || merged.length > total)) {
          setList({ items: [], status: 'loading', refreshed: true });
          return;
        }
        if (overlap || merged.length > total || (total && !items.length)) throw new Error('跟进明细不完整');
        setList({ items: merged, total, status: 'ready', refreshed: list.refreshed });
      })
      .catch(() => {
        if (!signal.aborted) setList({ ...list, status: 'error' });
      });
    return () => controller.abort();
  }, [bucket, list]);

  const next = list.total != null && list.items.length < list.total ? list.items.length : null;
  return {
    ...list, next,
    load: () => {
      if (list.status === 'loading' || (list.status === 'ready' && next === null)) return;
      setList({ ...list, status: 'loading', refreshed: list.refreshed && !list.items.length });
    },
  };
}
