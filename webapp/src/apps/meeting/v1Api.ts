// webapp/src/apps/meeting/v1Api.ts
// App 1 统一 /api/v1 契约客户端（ADR-006 P1.7 / P2.1–P2.5）
// 所有 Phase 2 新视图与内联复核操作统一经由 /api/v1 访问，支持 VITE_API_BASE + Bearer/Cookie/API-Key。

import { API_KEY, BASE_URL } from '../../api/client';
import type { ViewMeta } from '../../shared/viewMeta';

export interface QuoteAnchor {
  turn: number | string | null;
  quote: string;
}

/** G6.2：纪要对账标记。fromSummary = 纪要补充（不是会上发言）；summaryConflict = 纪要与逐字稿说法不一致 */
export interface SummaryMarkFields {
  fromSummary?: boolean;
  summaryConflict?: { quote: string; note: string };
}

export interface TopicFactItem extends SummaryMarkFields {
  id: string;
  text: string;
  kind: 'assumption' | 'fact';
  grade?: string | null;
  state?: string | null;
  anchors: number[];
  quotes?: QuoteAnchor[];
  /** G6.1：事实的陈述人 */
  speakerName?: string | null;
}

export interface TopicCommitmentItem extends SummaryMarkFields {
  id: string;
  text: string;
  ownerName: string | null;
  rawName: string | null;
  personId: string | null;
  state: string;
  progress: number | null;
  dueAt: string | null;
  overdueDays: number | null;
  unowned: boolean;
  proposedRelationCount: number;
  anchors: number[];
  meetingId: string | null;
}

export interface TopicDecisionItem extends SummaryMarkFields {
  id: string;
  title: string;
  rationale: string | null;
  proposerName: string | null;
  proposerPersonId: string | null;
  isCurrent: boolean;
  needsReview: boolean;
  reviewReason: string | null;
  weakestAssumptionGrade: string | null;
  displayState: string;
  proposedRelationCount: number;
  anchors: number[];
  meetingId: string | null;
  commitments: TopicCommitmentItem[];
}

export interface TopicStanceCard {
  personId: string | null;
  name: string;
  stance: 'support' | 'oppose' | 'reserved' | 'mixed' | 'stated' | 'follow_up' | 'alternative' | 'concern' | 'conditional' | 'proposal';
  /** G6.1：抽取得到的显式立场 */
  statements?: Array<{ id: string; text: string; stance: 'support' | 'oppose' | 'concern' | 'conditional' | 'proposal'; reported: boolean; anchors: number[] }>;
  positions?: Array<{ id: string; text: string; reported: boolean; anchors: number[] }>;
  claims: Array<{ id: string; text: string; kind: 'decision' | 'judgment'; anchors: number[] }>;
  concerns: Array<{ id: string; text: string; kind: 'tension' | 'counterfactual' | 'risk'; anchors: number[] }>;
  rejectedAlternatives?: Array<{ id: string; text: string; anchors: number[] }>;
  openQuestions: Array<{ id: string; text: string; status: string; anchors: number[] }>;
  progress: Array<{ id: string; text: string; state: string; progress: number | null; unowned: boolean } & SummaryMarkFields>;
}

export interface TopicQuestionItem extends SummaryMarkFields {
  id: string;
  text: string;
  status: string;
  timesRaised: number;
  lastRaisedMeetingId?: string;
  followUp?: { meetingId: string; evidence: Array<{ turn: number; quote: string }> };
  chronic: boolean;
  ownerName: string | null;
  ownerPersonId: string | null;
  proposedRelationCount: number;
  anchors: number[];
  meetingId: string | null;
}

export interface TopicRiskItem extends SummaryMarkFields {
  id: string;
  text: string;
  severity: string | null;
  heat: number | null;
  trend: string | null;
  hasAction: boolean;
  proposedRelationCount: number;
  anchors: number[];
}

export interface TopicTensionItem {
  id: string;
  topic: string;
  summary: string | null;
  intensity: number | null;
  parties: string[];
  anchors: number[];
}

export interface TopicBrief {
  sourceEvidence?: Array<{ node: string; turn: number; quote: string }>;
  id: string;
  /** G6.1：agenda = 议程项；other = 未挂上议程项的内容；cluster = 旧启发式聚类 */
  kind?: 'agenda' | 'cluster' | 'other';
  agendaItemId?: string | null;
  /** G6.1：小议程项（1–2 个节点，无决议 / 立场 / 张力），列表里折叠 */
  minor?: boolean;
  title: string;
  summary: string;
  tags: string[];
  hasTension: boolean;
  needsReview: boolean;
  hasChronicQuestion: boolean;
  backgroundFacts: TopicFactItem[];
  decisions: TopicDecisionItem[];
  stances: TopicStanceCard[];
  openQuestions: TopicQuestionItem[];
  tensions?: TopicTensionItem[];
  /** G6.1：没有归属人的判断 / 被否方案 */
  unattributed?: Array<{ id: string; text: string; kind: 'judgment' | 'counterfactual'; anchors: number[] }>;
  risks: TopicRiskItem[];
  anchors: number[];
  proposedRelationCount: number;
  unownedCount: number;
  meta: ViewMeta;
}

export interface TopicBriefsResponse {
  sourceExcerpts?: Record<number, string>;
  sourceTurnPreviews?: Record<number, string>;
  alternativeSourceTurns?: Record<number, string>;
  targetKind: 'meeting' | 'scope';
  targetId: string;
  title: string | null;
  topics: TopicBrief[];
  pendingProposedCount: number;
  pendingUnownedCount: number;
  meta: ViewMeta;
}

export interface EvidenceCitation {
  meetingId: string; title: string; date: string | null; excerpts: Array<{ line: number; text: string }>;
}
export interface ProfileEvidence {
  facts: Array<{ field: string; value: string; state: 'verified' | 'needs_review'; sources: EvidenceCitation[] }>;
  attendance: Array<{ meetingId: string; title: string; labels: string[]; sources: EvidenceCitation[] }>;
}

export interface PersonDossierResponse {
  identityEvidence?: ProfileEvidence;
  person: {
    id: string;
    name: string;
    aliases: string[];
    role: string | null;
    org: string | null;
  };
  reliability: {
    commitTotal: number;
    commitDone: number;
    commitSlipped: number;
    commitKeptRate: number | null;
    assumptionHitRate: number | null;
    counterfactualAccuracy: number | null;
    sampleN: number;
    displayState: string;
  };
  topics: Array<{
    topic: string;
    roleCount: number;
    latestStance: string | null;
    meetingCount: number;
  }>;
  stanceEvolution: Array<{
    id: string;
    topic: string;
    points: Array<{ meeting: string; date: string; value: string; confidence?: number; note?: string }>;
  }>;
  roleDistribution: Array<{ role: string; count: number }>;
  commitments: {
    summary: { total: number; done: number; onTrack: number; atRisk: number; slipped: number; cancelled: number };
    items: Array<{
      id: string;
      text: string;
      state: string;
      progress: number | null;
      dueAt: string | null;
      overdueDays: number | null;
      meetingId: string | null;
      meetingTitle: string | null;
      meetingDate: string | null;
      proposedRelationCount: number;
    }>;
  };
  decisions: Array<{
    id: string;
    title: string;
    rationale: string | null;
    isCurrent: boolean;
    needsReview: boolean;
    meetingId: string | null;
    meetingTitle: string | null;
    createdAt: string | null;
  }>;
  judgments: Array<{
    id: string;
    text: string;
    domain: string | null;
    reuseCount: number;
    meetingId: string | null;
  }>;
  questions: Array<{
    id: string;
    text: string;
    status: string;
    timesRaised: number;
    firstMeetingId: string | null;
  }>;
  silences: Array<{
    id: string;
    topic: string;
    anomalyScore: number | null;
    meetingId: string | null;
    meetingTitle: string | null;
  }>;
  meetings: Array<{
    id: string;
    title: string;
    meetingDate: string | null;
    role: string | null;
  }>;
  meta: ViewMeta;
}

export interface V1ReviewRelation {
  id: string;
  rel: string;
  layer: string;
  status: string;
  createdBy: string;
  confidence: number | null;
  meetingId: string | null;
  meetingTitle: string | null;
  meetingDate: string | null;
  evidence: unknown;
  src: { type: string; id: string; text: string | null; meetingId: string | null };
  dst: { type: string; id: string; text: string | null; meetingId: string | null };
}

export interface V1UnresolvedMention {
  id: string;
  meetingId: string;
  rawName: string;
  occurrences: number;
  status: string;
  candidates: Array<{ personId: string; name: string; score?: number }>;
}

export interface V1PersonOption {
  id: string;
  name: string;
  role: string | null;
  org: string | null;
}

function buildHeaders(hasBody: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  if (hasBody) headers['Content-Type'] = 'application/json';
  try {
    const bearer = typeof localStorage !== 'undefined' ? localStorage.getItem('cp_bearer_token') : null;
    if (bearer) {
      headers.Authorization = `Bearer ${bearer}`;
    } else if (API_KEY) {
      headers['X-API-Key'] = API_KEY;
    }
  } catch {
    if (API_KEY) headers['X-API-Key'] = API_KEY;
  }
  return headers;
}

async function v1Fetch<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const hasBody = body !== undefined;
  const base = BASE_URL.replace(/\/$/, '');
  const res = await fetch(`${base}${path}`, {
    method,
    credentials: 'include',
    headers: buildHeaders(hasBody),
    body: hasBody ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const json = await res.json();
      msg = json?.message || json?.error || msg;
    } catch { /* ignore */ }
    const err = new Error(`${method} ${path} → ${res.status}: ${msg}`);
    (err as any).status = res.status;
    throw err;
  }
  return res.json() as Promise<T>;
}

export const meetingV1Api = {
  getMeetingTopics(meetingId: string) {
    return v1Fetch<TopicBriefsResponse>('GET', `/meeting-notes/meetings/${encodeURIComponent(meetingId)}/topics`);
  },
  getScopeTopics(scopeId: string) {
    return v1Fetch<TopicBriefsResponse>('GET', `/scopes/${encodeURIComponent(scopeId)}/topics`);
  },
  getPersonDossier(personId: string, opts?: { scopeId?: string | null; meetingId?: string | null; days?: number | null }) {
    const q = new URLSearchParams();
    if (opts?.scopeId) q.set('scopeId', opts.scopeId);
    if (opts?.meetingId) q.set('meetingId', opts.meetingId);
    if (opts?.days) q.set('days', String(opts.days));
    const qs = q.toString();
    return v1Fetch<PersonDossierResponse>('GET', `/people/${encodeURIComponent(personId)}/dossier${qs ? `?${qs}` : ''}`);
  },
  getLedger(kind: 'commitments' | 'decisions' | 'assumptions' | 'questions' | 'risks' | 'judgments', opts?: { scopeId?: string | null; limit?: number }) {
    const q = new URLSearchParams();
    if (opts?.scopeId) q.set('scopeId', opts.scopeId);
    if (opts?.limit) q.set('limit', String(opts.limit));
    const qs = q.toString();
    return v1Fetch<{ kind: string; items: any[]; meta: ViewMeta }>('GET', `/ledger/${kind}${qs ? `?${qs}` : ''}`);
  },
  listReviewRelations(opts?: { status?: string; meetingId?: string | null; nodeId?: string | null; limit?: number }) {
    const q = new URLSearchParams();
    if (opts?.status) q.set('status', opts.status);
    if (opts?.meetingId) q.set('meetingId', opts.meetingId);
    if (opts?.nodeId) q.set('nodeId', opts.nodeId);
    if (opts?.limit) q.set('limit', String(opts.limit));
    const qs = q.toString();
    return v1Fetch<{ items: V1ReviewRelation[] }>('GET', `/relations/review${qs ? `?${qs}` : ''}`);
  },
  confirmRelation(id: string) {
    return v1Fetch<{ ok: boolean; relation: { id: string; status: string; createdBy: string; rel: string } }>(
      'POST',
      `/relations/${encodeURIComponent(id)}/confirm`,
    );
  },
  rejectRelation(id: string, reason?: string) {
    return v1Fetch<{ ok: boolean; relation: { id: string; status: string; createdBy: string; rel: string } }>(
      'POST',
      `/relations/${encodeURIComponent(id)}/reject`,
      reason ? { reason } : {},
    );
  },
  listUnresolvedMentions(opts?: { status?: string; meetingId?: string | null; limit?: number }) {
    const q = new URLSearchParams();
    if (opts?.status) q.set('status', opts.status);
    if (opts?.meetingId) q.set('meetingId', opts.meetingId);
    if (opts?.limit) q.set('limit', String(opts.limit));
    const qs = q.toString();
    return v1Fetch<{ items: V1UnresolvedMention[] }>('GET', `/unresolved-mentions${qs ? `?${qs}` : ''}`);
  },
  bindUnresolvedMention(id: string, personId: string) {
    return v1Fetch<{ ok: boolean }>('POST', `/unresolved-mentions/${encodeURIComponent(id)}/bind`, { personId });
  },
  bindUnownedCommitment(commitmentId: string, personId: string) {
    return v1Fetch<{ ok: boolean; commitmentId: string; personId: string; ownerName: string; addedAlias: string | null }>(
      'POST',
      `/commitments/${encodeURIComponent(commitmentId)}/bind-person`,
      { personId },
    );
  },
  createPersonFromMention(id: string, canonicalName?: string) {
    return v1Fetch<{ ok: boolean; personId?: string }>(
      'POST',
      `/unresolved-mentions/${encodeURIComponent(id)}/create`,
      canonicalName ? { canonicalName } : {},
    );
  },
  listPeople(q?: string) {
    const qs = q ? `?q=${encodeURIComponent(q)}&limit=50` : '?limit=50';
    return v1Fetch<{ items: V1PersonOption[] }>('GET', `/people${qs}`);
  },
};
