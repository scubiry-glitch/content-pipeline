import { useCallback, useEffect, useMemo, useState } from 'react';
import { meetingNotesApi, type MeetingTodayStats } from '../../../api/meetingNotes';
import { relationReviewApi } from '../../../api/relationReview';
import { ceoPlanningApi, type PlanningBundle } from '../../../apps/ceo/planning/planningApi';
import { knowledgeRequest, type KnowledgeViewResponse } from '../../../apps/knowledge/knowledgeApi';
import { localDay } from '../../../apps/meeting/calendarDay';
import { fetchFollowUps } from '../../../apps/meeting/today/todayData';
import type { ViewMeta } from '../../../shared/viewMeta';
import {
  latestMeetings, mapRelation, meetingDay, mergeSignals,
  type RecentDocumentBrief, type RecentMeetingBrief, type RelationBrief, type SignalBrief,
} from '../usePortalBriefing';

export interface DeskFeed {
  plan: PlanningBundle | null;
  stats: MeetingTodayStats | null;
  signals: SignalBrief[];
  relations: RelationBrief[];
  loading: boolean;
  failed: string[];
  reload: () => void;
}

interface Sources {
  plan: PlanningBundle | null;
  stats: MeetingTodayStats | null;
  meetings: RecentMeetingBrief[];
  documents: RecentDocumentBrief[];
  proposed: RelationBrief[];
  active: RelationBrief[];
}

type Scope = 'desk' | 'meetings' | 'knowledge' | 'ceo';

interface Snapshot extends Sources {
  scope: Scope;
  workspaceId: string | null;
  attempt: number;
  loading: boolean;
  failed: string[];
}

const EMPTY: Snapshot = {
  scope: 'desk', workspaceId: null, attempt: 0, loading: false, failed: [],
  plan: null, stats: null, meetings: [], documents: [], proposed: [], active: [],
};

async function readPlan(workspaceId: string) {
  const plan = await ceoPlanningApi.getPlanning({ expectedWorkspaceId: workspaceId });
  // 纯 legacy 来源也会标记为 degraded，仍可读取已有安排和复盘。
  const { dailyFocus, agenda, weeklyReview } = plan;
  if (!Array.isArray(dailyFocus) || !Array.isArray(agenda) || !weeklyReview?.commitmentScorecard ||
      (plan.meta?.display_state === 'degraded' && !dailyFocus.length && !agenda.length &&
        !plan.dependsOnIds?.length && !weeklyReview.attentionSummary?.length)) {
    throw new Error('规划暂时无法加载');
  }
  return plan;
}

function validInputs(items: unknown, meta?: ViewMeta) {
  return Array.isArray(items) && (items.length > 0 || meta?.display_state !== 'degraded') &&
    items.every(item => typeof item?.id === 'string' && item.id.trim() &&
      (item.title == null || typeof item.title === 'string'));
}

async function readMeetings(signal: AbortSignal): Promise<RecentMeetingBrief[]> {
  const { items, meta } = await meetingNotesApi.listMeetings({ limit: 50 }, signal);
  if (!validInputs(items, meta)) throw new Error('会议暂时无法加载');
  // 列表按入库时间返回。保留整页按发生日排序，留到混排时剔除未来日期再截断。
  return latestMeetings(items, items.length).map(m => ({
    id: m.id,
    title: m.title || '未命名会议',
    date: meetingDay(m) ?? undefined,
    meetingKind: m.meeting_kind || undefined,
    status: m.last_run?.state,
  }));
}

async function readDocuments(workspaceId: string, signal: AbortSignal) {
  // 接口按文档 ID 返回，按原门户口径取满一页再混排，前置时间上限避免未来日期挤占名额。
  const now = Date.now();
  const query = new URLSearchParams({
    workspaceId, limit: '200',
    from: new Date(now - 30 * 86_400_000).toISOString(), to: new Date(now).toISOString(),
  });
  const { data, meta } = await knowledgeRequest<KnowledgeViewResponse<{ items: RecentDocumentBrief[] }>>(
    '/knowledge/documents?' + query, 'GET', signal,
  );
  if (!validInputs(data?.items, meta)) throw new Error('文档暂时无法加载');
  return data.items;
}

async function readRelations(workspaceId: string, status: 'proposed' | 'active') {
  const { items } = await relationReviewApi.list({ status, limit: 20 });
  return items.filter(r => r.workspaceId === workspaceId && r.status === status && r.layer === 'L2')
    .slice(0, 5).map(mapRelation);
}

export function useDeskFeed(workspaceId?: string | null, scope: Scope = 'desk'): DeskFeed {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState(EMPTY);
  const reload = useCallback(() => setAttempt(n => n + 1), []);

  useEffect(() => {
    if (!workspaceId) {
      setState(EMPTY);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setState({ ...EMPTY, scope, workspaceId, attempt, loading: true });

    // 不支持 AbortSignal 的客户端也要丢弃切区或重试前发出的请求结果。
    async function read<K extends keyof Sources>(key: K, label: string, load: () => Promise<Sources[K]>) {
      try {
        const value = await load();
        if (!signal.aborted) setState(prev => ({ ...prev, [key]: value }));
      } catch {
        if (!signal.aborted) setState(prev => ({ ...prev, failed: [...prev.failed, label] }));
      }
    }

    const meetings = scope === 'desk' || scope === 'meetings';
    void Promise.all([
      (scope === 'desk' || scope === 'ceo') && read('plan', '规划', () => readPlan(workspaceId)),
      meetings && read('stats', '今日统计', fetchFollowUps),
      meetings && read('meetings', '会议', () => readMeetings(signal)),
      (scope === 'desk' || scope === 'knowledge') && read('documents', '文档', () => readDocuments(workspaceId, signal)),
      meetings && read('proposed', '待复核关系', () => readRelations(workspaceId, 'proposed')),
      meetings && read('active', '已生效关系', () => readRelations(workspaceId, 'active')),
    ]).then(() => {
      if (!signal.aborted) setState(prev => ({ ...prev, loading: false }));
    });
    return () => controller.abort();
  }, [workspaceId, scope, attempt]);

  // effect 在渲染后执行。切区的第一帧也不能展示旧工作区的内容。
  const current = workspaceId && workspaceId === state.workspaceId && scope === state.scope && state.attempt === attempt
    ? state : { ...EMPTY, loading: Boolean(workspaceId) };
  const { plan, stats, meetings, documents, proposed, active, loading, failed } = current;
  const today = localDay(new Date());
  const signals = useMemo(() => {
    // 两个来源各留六条。切换到单一类型时，不受另一类最近更新数量的影响。
    const count = { meeting: 0, document: 0 };
    return mergeSignals(meetings, documents, today, meetings.length + documents.length)
      .filter(item => ++count[item.source] <= 6);
  }, [meetings, documents, today]);
  const relations = useMemo(() => [...proposed, ...active], [proposed, active]);
  return { plan, stats, loading, failed, reload, signals, relations };
}
