// usePortalBriefing — 聚合中枢大厅所需的真实实时数据（静默容错，严格不编造）

import { useEffect, useState } from 'react';
import { meetingNotesApi } from '../../api/meetingNotes';
import { knowledgeRequest } from '../../apps/knowledge/knowledgeApi';
import { fetchCeoDirty, type CeoDirtyItem } from '../../api/ceoDirty';
import {
  relationReviewApi,
  relLabel,
  NODE_TYPE_LABEL,
  normalizeEvidence,
  type ReviewRelation,
} from '../../api/relationReview';

export interface RecentMeetingBrief {
  id: string;
  title: string;
  date?: string;
  meetingKind?: string;
  status?: string;
}

/** 首页「信号入水口」：会议纪要与知识库文档混排 */
export interface SignalBrief {
  key: string;
  source: 'meeting' | 'document';
  title: string;
  date?: string;
  tag: string;
  note: string;
  href: string;
}

export interface RecentDocumentBrief {
  id: string;
  title: string;
  at?: string | null;
  lineKeys?: string[];
}

export interface RelationBrief {
  id: string;
  rel: string;
  relLabel: string;
  status: string;
  srcText: string;
  dstText: string;
  srcTypeLabel: string;
  dstTypeLabel: string;
  meetingId: string | null;
  meetingTitle: string | null;
  meetingDate: string | null;
  quote: string | null;
  turn: string | number | null;
  confidence: number | null;
}

export interface PortalBriefingData {
  loading: boolean;
  meetingsTotal: number | null;
  recentMeetings: RecentMeetingBrief[];
  recentSignals: SignalBrief[];
  /** 近 30 天入库的知识库文档数 */
  recentDocumentsTotal: number | null;
  commitmentsTotal: number | null;
  commitmentsDueThisWeek: number | null;
  openQuestionsTotal: number | null;
  longUnresolvedQuestions: number | null;
  newJudgmentsTotal: number | null;
  factsTotal: number | null;
  entitiesTotal: number | null;
  ceoDirtyItems: CeoDirtyItem[];
  ceoDirtyRooms: string[];
  relationsAvailable?: boolean;
  proposedRelations: RelationBrief[];
  activeRelations: RelationBrief[];
  latestRunLabel: string | null;
}

const INITIAL_DATA: PortalBriefingData = {
  loading: true,
  meetingsTotal: null,
  recentMeetings: [],
  recentSignals: [],
  recentDocumentsTotal: null,
  commitmentsTotal: null,
  commitmentsDueThisWeek: null,
  openQuestionsTotal: null,
  longUnresolvedQuestions: null,
  newJudgmentsTotal: null,
  factsTotal: null,
  entitiesTotal: null,
  ceoDirtyItems: [],
  ceoDirtyRooms: [],
  proposedRelations: [],
  activeRelations: [],
  latestRunLabel: null,
};

export function mapRelation(r: ReviewRelation): RelationBrief {
  const ev = normalizeEvidence(r.evidence);
  const firstEv = ev[0] ?? null;
  return {
    id: r.id,
    rel: r.rel,
    relLabel: relLabel(r.rel),
    status: r.status,
    srcText: r.src?.text?.trim() || r.src?.id || '未命名节点',
    dstText: r.dst?.text?.trim() || r.dst?.id || '历史节点',
    srcTypeLabel: NODE_TYPE_LABEL[r.src?.type ?? ''] ?? '节点',
    dstTypeLabel: NODE_TYPE_LABEL[r.dst?.type ?? ''] ?? '节点',
    meetingId: r.meetingId ?? r.src?.meetingId ?? null,
    meetingTitle: r.meetingTitle ?? null,
    meetingDate: r.meetingDate ? String(r.meetingDate).slice(0, 10) : null,
    quote: firstEv?.quote ?? null,
    turn: firstEv?.turn ?? null,
    confidence: typeof r.confidence === 'number' ? r.confidence : null,
  };
}

/** 会议发生日 YYYY-MM-DD：occurred_at（已含 analysis.date 回退）→ 旧字段 date → 入库时间 */
export function meetingDay(m: { occurred_at?: unknown; date?: unknown; created_at?: unknown }): string | null {
  for (const v of [m.occurred_at, m.date, m.created_at]) {
    const day = typeof v === 'string' ? v.slice(0, 10) : '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  }
  return null;
}

/** 首页「信号入水口」：按会议发生日倒序，同日按入库时间倒序，取前 6 */
export function latestMeetings<T extends { occurred_at?: unknown; date?: unknown; created_at?: unknown }>(items: T[], n = 6): T[] {
  const at = (m: T) => String(m.created_at ?? '');
  return [...items]
    .sort((a, b) => (meetingDay(b) ?? '').localeCompare(meetingDay(a) ?? '') || at(b).localeCompare(at(a)))
    .slice(0, n);
}

const DOC_WINDOW_DAYS = 30;

/** 会议与文档按日期倒序混排；日期晚于今天的视为错标，不进首页 */
export function mergeSignals(
  meetings: RecentMeetingBrief[],
  documents: RecentDocumentBrief[],
  today: string,
  n = 6,
): SignalBrief[] {
  const fromMeetings: SignalBrief[] = meetings.map((m) => ({
    key: `meeting:${m.id}`,
    source: 'meeting',
    title: m.title,
    date: m.date,
    tag: m.meetingKind || '纪要',
    note: m.status === 'done' ? '三轴结构化已完成 · 可追溯原话' : '点击查看三轴拆解与引文',
    href: `/meeting/${m.id}/a`,
  }));
  const fromDocuments: SignalBrief[] = documents.map((d) => {
    const lines = d.lineKeys?.length ?? 0;
    return {
      key: `document:${d.id}`,
      source: 'document',
      title: d.title || '未命名文档',
      date: meetingDay({ occurred_at: d.at ?? undefined }) ?? undefined,
      tag: '文档',
      note: lines > 0 ? `已入知识库 · 归入 ${lines} 条故事线` : '已入知识库 · 待归属故事线',
      href: `/kb/nodes/${encodeURIComponent(d.id)}?kind=document`,
    };
  });
  return [...fromMeetings, ...fromDocuments]
    .filter((x) => !x.date || x.date <= today)
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
    .slice(0, n);
}

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fetchRecentDocuments(workspaceId?: string | null) {
  if (!workspaceId) return Promise.resolve(null);
  const q = new URLSearchParams({
    workspaceId,
    limit: '200',
    from: new Date(Date.now() - DOC_WINDOW_DAYS * 86_400_000).toISOString(),
  });
  return knowledgeRequest<{ data: { items: RecentDocumentBrief[]; total: number } }>('/knowledge/documents?' + q);
}

function extractTotal(v: unknown): number | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.total === 'number') return o.total;
  if (typeof o.totalCount === 'number') return o.totalCount;
  if (Array.isArray(v)) return v.length;
  return null;
}

export function usePortalBriefing(workspaceId?: string | null): PortalBriefingData {
  const [data, setData] = useState<PortalBriefingData>(INITIAL_DATA);

  useEffect(() => {
    let cancelled = false;
    setData(INITIAL_DATA);

    Promise.allSettled([
      // 列表按入库时间倒序；批量补录旧会议会把新会议挤出前几条，所以多取一页再按会议日期排
      meetingNotesApi.listMeetings({ limit: 50 }),
      meetingNotesApi.getTodayStats(),
      fetchCeoDirty(),
      relationReviewApi.list({ status: 'proposed', limit: 5 }),
      relationReviewApi.list({ status: 'active', limit: 5 }),
      meetingNotesApi.listRuns({ limit: 4, state: 'done' }),
      fetch('/api/v1/content-library/facts?limit=1').then((r) => (r.ok ? r.json() : null)),
      fetch('/api/v1/content-library/entities?limit=1').then((r) => (r.ok ? r.json() : null)),
      fetchRecentDocuments(workspaceId),
    ]).then(
      ([
        rMeetings,
        rStats,
        rDirty,
        rRelProp,
        rRelAct,
        rRuns,
        rFacts,
        rEntities,
        rDocuments,
      ]) => {
        if (cancelled) return;

        const meetingPayload = rMeetings.status === 'fulfilled' ? (rMeetings.value as any) : null;
        const recentMeetings: RecentMeetingBrief[] = Array.isArray(meetingPayload?.items)
          ? latestMeetings(meetingPayload.items).map((m: any) => ({
              id: String(m.id),
              title: String(m.title || '未命名会议'),
              date: meetingDay(m) ?? undefined,
              meetingKind: m.meeting_kind ? String(m.meeting_kind) : undefined,
              status: m.last_run?.state ? String(m.last_run.state) : undefined,
            }))
          : [];
        const recentDocuments: RecentDocumentBrief[] =
          rDocuments.status === 'fulfilled' && Array.isArray(rDocuments.value?.data?.items) ? rDocuments.value.data.items : [];
        // 列表接口不给总数：一页取完才是准数，否则显示「—」，避免把页大小当总场次
        const meetingsTotal =
          typeof meetingPayload?.total === 'number'
            ? meetingPayload.total
            : Array.isArray(meetingPayload?.items) && !meetingPayload?.nextCursor
              ? meetingPayload.items.length
              : null;

        const statsPayload = rStats.status === 'fulfilled' ? rStats.value : null;
        const ceoDirtyItems = rDirty.status === 'fulfilled' ? rDirty.value : [];
        const ceoDirtyRooms = Array.from(
          new Set(ceoDirtyItems.map((d) => String(d.room || d.axis || '')).filter(Boolean)),
        );

        const proposedRelations =
          rRelProp.status === 'fulfilled' && Array.isArray(rRelProp.value?.items)
            ? rRelProp.value.items.map(mapRelation)
            : [];
        const activeRelations =
          rRelAct.status === 'fulfilled' && Array.isArray(rRelAct.value?.items)
            ? rRelAct.value.items.map(mapRelation)
            : [];

        const runsItems =
          rRuns.status === 'fulfilled' && Array.isArray(rRuns.value?.items) ? rRuns.value.items : [];
        const firstRun = runsItems[0];
        const latestRunLabel = firstRun
          ? `${firstRun.mode || firstRun.axis || 'staged'} · ${firstRun.state || 'done'}`
          : null;

        setData({
          loading: false,
          meetingsTotal,
          recentMeetings,
          recentSignals: mergeSignals(recentMeetings, recentDocuments, localToday()),
          recentDocumentsTotal: rDocuments.status === 'fulfilled' ? rDocuments.value?.data?.total ?? null : null,
          commitmentsTotal: statsPayload?.commitments?.total ?? null,
          commitmentsDueThisWeek: statsPayload?.commitments?.dueThisWeek ?? null,
          openQuestionsTotal: statsPayload?.openQuestions?.total ?? null,
          longUnresolvedQuestions: statsPayload?.openQuestions?.longUnresolved ?? null,
          newJudgmentsTotal: statsPayload?.newJudgments?.total ?? null,
          factsTotal: rFacts.status === 'fulfilled' ? extractTotal(rFacts.value) : null,
          entitiesTotal: rEntities.status === 'fulfilled' ? extractTotal(rEntities.value) : null,
          ceoDirtyItems,
          ceoDirtyRooms,
          relationsAvailable: rRelProp.status === 'fulfilled' && Array.isArray(rRelProp.value?.items),
          proposedRelations,
          activeRelations,
          latestRunLabel,
        });
      },
    );

    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  return data;
}
