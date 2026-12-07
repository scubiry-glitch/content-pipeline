// usePortalBriefing — 聚合中枢大厅所需的真实实时数据（静默容错，严格不编造）

import { useEffect, useState } from 'react';
import { meetingNotesApi } from '../../api/meetingNotes';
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
  commitmentsTotal: number | null;
  commitmentsDueThisWeek: number | null;
  openQuestionsTotal: number | null;
  longUnresolvedQuestions: number | null;
  newJudgmentsTotal: number | null;
  factsTotal: number | null;
  entitiesTotal: number | null;
  ceoDirtyItems: CeoDirtyItem[];
  ceoDirtyRooms: string[];
  proposedRelations: RelationBrief[];
  activeRelations: RelationBrief[];
  latestRunLabel: string | null;
}

const INITIAL_DATA: PortalBriefingData = {
  loading: true,
  meetingsTotal: null,
  recentMeetings: [],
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

function mapRelation(r: ReviewRelation): RelationBrief {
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
    setData((prev) => ({ ...prev, loading: true }));

    Promise.allSettled([
      meetingNotesApi.listMeetings({ limit: 6 }),
      meetingNotesApi.getTodayStats(),
      fetchCeoDirty(),
      relationReviewApi.list({ status: 'proposed', limit: 5 }),
      relationReviewApi.list({ status: 'active', limit: 5 }),
      meetingNotesApi.listRuns({ limit: 4, state: 'done' }),
      fetch('/api/v1/content-library/facts?limit=1').then((r) => (r.ok ? r.json() : null)),
      fetch('/api/v1/content-library/entities?limit=1').then((r) => (r.ok ? r.json() : null)),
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
      ]) => {
        if (cancelled) return;

        const meetingPayload = rMeetings.status === 'fulfilled' ? (rMeetings.value as any) : null;
        const recentMeetings: RecentMeetingBrief[] = Array.isArray(meetingPayload?.items)
          ? meetingPayload.items.map((m: any) => ({
              id: String(m.id),
              title: String(m.title || '未命名会议'),
              date: m.date ? String(m.date).slice(0, 10) : undefined,
              meetingKind: m.meeting_kind ? String(m.meeting_kind) : undefined,
              status: m.last_run?.state ? String(m.last_run.state) : undefined,
            }))
          : [];
        const meetingsTotal =
          typeof meetingPayload?.total === 'number'
            ? meetingPayload.total
            : recentMeetings.length > 0
              ? recentMeetings.length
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
          commitmentsTotal: statsPayload?.commitments?.total ?? null,
          commitmentsDueThisWeek: statsPayload?.commitments?.dueThisWeek ?? null,
          openQuestionsTotal: statsPayload?.openQuestions?.total ?? null,
          longUnresolvedQuestions: statsPayload?.openQuestions?.longUnresolved ?? null,
          newJudgmentsTotal: statsPayload?.newJudgments?.total ?? null,
          factsTotal: rFacts.status === 'fulfilled' ? extractTotal(rFacts.value) : null,
          entitiesTotal: rEntities.status === 'fulfilled' ? extractTotal(rEntities.value) : null,
          ceoDirtyItems,
          ceoDirtyRooms,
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
