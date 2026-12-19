// webapp/src/apps/knowledge/knowledgeApi.ts
// App 2 知识应用客户端。

import { API_KEY, BASE_URL } from '../../api/client';
import type { ViewMeta } from '../../shared/viewMeta';
import type { GraphLineSummary, KnowledgeGraphData } from './graphModel';
import type { KnowledgeOverview } from './overviewModel';
import type { KnowledgePivotData, KnowledgeSourceKind, PivotDimension } from './pivotModel';
import type { AttentionData, AttentionEvidence, AttentionTarget } from './attentionModel';
import type { StorylineDetailData, StorylineGoalView } from './storylinesModel';
import type { KnowledgeTimelineData } from './timelineModel';
import type {
  DailyIngestRow,
  IngestFailureRow,
  IngestPinRow,
  IngestProgressData,
  KnowledgeNodeItem,
  RegistryEntryItem,
} from './KnowledgeOpsViews';

export interface KnowledgeViewResponse<T> {
  data: T;
  meta: ViewMeta;
}

export interface MatrixProject { key: string; label: string; scopeId: string | null; source: 'scope' | 'facet' | 'both' }
export interface MatrixCell { projectKey: string; documentCount: number; meetingCount: number; assetIds: string[] }
export interface MatrixRow {
  capabilityId: string; capabilityName: string; domainId: string | null; domainName: string | null;
  total: number; cells: MatrixCell[];
}
export interface CapabilityMatrix { projects: MatrixProject[]; rows: MatrixRow[]; holes: number; untaggedDocuments: number }
export interface CellDocument { id: string; title: string | null; created_at: string; is_meeting: boolean }

export function knowledgeHeaders(): Record<string, string> {
  const h: Record<string, string> = {};
  try {
    const bearer = typeof localStorage !== 'undefined' ? localStorage.getItem('cp_bearer_token') : null;
    if (bearer) h.Authorization = `Bearer ${bearer}`;
    else if (API_KEY) h['X-API-Key'] = API_KEY;
  } catch {
    if (API_KEY) h['X-API-Key'] = API_KEY;
  }
  return h;
}

export interface QcDimensionDef { key: string; label: string; app: 'app1' | 'app2' | 'app3'; direction: 'higher' | 'lower'; ok: number; warn: number; unit: 'ratio' | 'hours' | 'count'; describe: string }
export interface QcDimensionResult { key: string; label: string; app: 'app1' | 'app2' | 'app3'; value: number | null; score: number | null; status: 'ok' | 'warn' | 'fail' | 'na'; raw: { num?: number; den?: number; value?: number | null } }
export interface QcDay { day: string; overall: number | null; status: 'ok' | 'warn' | 'fail' | 'na'; dimensions: QcDimensionResult[]; computed_at: string }
export interface GoldStandardItem {
  id: string;
  kind: 'storyline' | 'document' | 'synthesis';
  target_id: string;
  title: string;
  expected_score: number | null;
  expected_tier: 'high' | 'mid' | 'low' | null;
  rubric_notes: string | null;
  tags: string[];
  updated_at: string;
}
export interface QcHistorySummary {
  windowDays: number;
  latestOverall: number | null;
  previousOverall: number | null;
  deltaOverall: number | null;
  trend: 'improving' | 'stable' | 'regressing' | 'na';
  okDays: number;
  warnDays: number;
  failDays: number;
  series: Array<{ day: string; overall: number | null; status: string }>;
}

export interface QcSnapshot {
  latest: QcHistorySummary['series'][number] | null;
  deltaOverall: number | null;
}

export interface PivotAxisValue { id: string; label: string; total: number }
export interface PivotCount { row: string; col: string; count: number }
export interface KnowledgePivot {
  row: string; col: string; dimensions: string[];
  rows: PivotAxisValue[]; cols: PivotAxisValue[]; cells: PivotCount[];
  pairCount: number; countedPairs: number; grandTotal: number;
}
export type PivotSource = 'document' | 'discussion' | 'meeting_question' | 'meeting_signal';

export class KnowledgeRequestError extends Error {
  constructor(public status: number, public details: unknown, message: string) { super(message); }
}
export async function knowledgeRequest<T>(path: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'GET', signal?: AbortSignal, body?: unknown): Promise<T> {
  const base = BASE_URL.replace(/\/$/, '');
  const res = await fetch(`${base}${path}`, {
    method,
    credentials: 'include',
    headers: body === undefined ? knowledgeHeaders() : { ...knowledgeHeaders(), 'Content-Type': 'application/json' },
    signal,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    let msg = res.statusText;
    let details;
    try { details = await res.json(); msg = details?.message || msg; } catch { /* ignore */ }
    throw new KnowledgeRequestError(res.status, details, `${res.status}: ${msg}`);
  }
  return res.json() as Promise<T>;
}

function request<T>(
  fullPath: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET',
  body?: unknown,
): Promise<T> {
  return knowledgeRequest<T>(fullPath, method, undefined, body);
}

function get<T>(path: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET', body?: unknown): Promise<T> {
  return request<T>(`/content-library${path}`, method, body);
}

function getPivot(params: {
  row: PivotDimension;
  col: PivotDimension;
  source?: KnowledgeSourceKind;
  scopeId?: string;
  months?: number;
}): Promise<KnowledgeViewResponse<KnowledgePivotData>>;
function getPivot(
  workspaceId: string,
  row: string,
  col: string,
  source: PivotSource | '',
  signal?: AbortSignal,
): Promise<{ data: KnowledgePivot; meta: ViewMeta }>;
function getPivot(
  first:
    | string
    | { row: PivotDimension; col: PivotDimension; source?: KnowledgeSourceKind; scopeId?: string; months?: number },
  row?: string,
  col?: string,
  source?: PivotSource | '',
  signal?: AbortSignal,
) {
  if (typeof first === 'string') {
    const q = new URLSearchParams({ workspaceId: first, row: row ?? '', col: col ?? '' });
    if (source) q.set('source', source);
    return knowledgeRequest<{ data: KnowledgePivot; meta: ViewMeta }>(`/knowledge/pivot?${q}`, 'GET', signal);
  }
  const q = new URLSearchParams({ row: first.row, col: first.col });
  if (first.source) q.set('source', first.source);
  if (first.scopeId) q.set('scopeId', first.scopeId);
  if (first.months !== undefined) q.set('months', String(first.months));
  return request<KnowledgeViewResponse<KnowledgePivotData>>(`/knowledge/pivot?${q}`);
}

export const knowledgeApi = {
  getAttention(params: { scopeId?: string; weeks?: number } = {}) {
    const q = new URLSearchParams();
    if (params.scopeId) q.set('scopeId', params.scopeId);
    if (params.weeks) q.set('weeks', String(params.weeks));
    const qs = q.toString();
    return request<KnowledgeViewResponse<AttentionData>>(`/knowledge/attention${qs ? `?${qs}` : ''}`);
  },
  getAttentionEvidence(target: AttentionTarget, week: { start: string; end: string } | null, scopeId?: string) {
    const q = new URLSearchParams();
    if (target.kind === 'line') q.set('line', target.key);
    else if (target.kind === 'group') q.set('group', target.id);
    else q.set('unrouted', '1');
    if (week) {
      q.set('from', week.start);
      q.set('to', week.end);
    }
    if (scopeId) q.set('scopeId', scopeId);
    return request<KnowledgeViewResponse<AttentionEvidence>>(`/knowledge/attention/evidence?${q}`);
  },
  getOverview(signal?: AbortSignal) {
    return knowledgeRequest<KnowledgeViewResponse<KnowledgeOverview>>('/knowledge/overview', 'GET', signal);
  },
  getQcSnapshot(signal?: AbortSignal) {
    return knowledgeRequest<KnowledgeViewResponse<QcSnapshot>>('/knowledge/overview/qc', 'GET', signal);
  },
  getGraph(params: { source?: KnowledgeSourceKind; scopeId?: string } = {}) {
    const q = new URLSearchParams();
    if (params.source) q.set('source', params.source);
    if (params.scopeId) q.set('scopeId', params.scopeId);
    const qs = q.toString();
    return request<KnowledgeViewResponse<KnowledgeGraphData>>(`/knowledge/graph${qs ? `?${qs}` : ''}`);
  },
  renameSubject(subjectId: string, name: string) {
    return get(`/subjects/${encodeURIComponent(subjectId)}`, 'PATCH', { name });
  },
  createSubject(name: string, domainId?: string) {
    const body: Record<string, string> = { name };
    if (domainId) body.domainId = domainId;
    return get<{ id: string; name: string; domain: { domainId: string; domainName: string } | null }>('/subjects', 'POST', body);
  },
  moveSubjectDomain(subjectId: string, domainId: string) {
    return get(`/subjects/${encodeURIComponent(subjectId)}/domain`, 'PATCH', { domainId });
  },
  assignStorylineTopic(storylineId: string, topicId: string | null) {
    return get(`/storylines/${encodeURIComponent(storylineId)}/topic`, 'PATCH', { topicId });
  },
  listStorylines(params: { q?: string; source?: KnowledgeSourceKind; scopeId?: string; limit?: number; offset?: number } = {}) {
    const q = new URLSearchParams();
    if (params.q) q.set('q', params.q);
    if (params.source) q.set('source', params.source);
    if (params.scopeId) q.set('scopeId', params.scopeId);
    if (params.limit) q.set('limit', String(params.limit));
    if (params.offset) q.set('offset', String(params.offset));
    const qs = q.toString();
    return request<KnowledgeViewResponse<{ items: GraphLineSummary[]; total: number; limit: number; offset: number }>>(
      `/knowledge/storylines${qs ? `?${qs}` : ''}`,
    );
  },
  getStorylineDetail(lineKey: string, context?: { workspaceId: string; scopeId?: string; source?: PivotSource }, signal?: AbortSignal) {
    const params = new URLSearchParams();
    if (context?.workspaceId) params.set('workspaceId', context.workspaceId);
    if (context?.scopeId) params.set('scopeId', context.scopeId);
    if (context?.source) params.set('source', context.source);
    const query = params.size ? `?${params}` : '';
    return knowledgeRequest<KnowledgeViewResponse<StorylineDetailData>>(`/knowledge/storylines/${encodeURIComponent(lineKey)}${query}`, 'GET', signal);
  },
  getStorylineGoal(lineKey: string) {
    return get<{ goal: StorylineGoalView | null }>(`/storylines/${encodeURIComponent(lineKey)}/goal`);
  },
  saveStorylineGoal(lineKey: string, goal: string, confirmed = true) {
    return get<{ record: StorylineGoalView; updated: boolean; preserved: boolean }>(
      `/storylines/${encodeURIComponent(lineKey)}/goal`,
      'PATCH',
      { goal, confirmed },
    );
  },
  synthesizeStoryline(lineKey: string) {
    return get<{
      lineKey: string;
      jobStatus: string;
      modelCalls: number;
      source: string;
      goal: string | null;
      goalPreserved: boolean;
      judgment: string;
      conclusions: string[];
      keyFacts: string[];
      fiveW2H?: Record<string, string>;
      factCheck?: { claims: Array<{ claim: string; status: string }> };
      consensus?: { agreements: string[]; divergences: string[] };
    }>(`/storylines/${encodeURIComponent(lineKey)}/synthesize`, 'POST', {});
  },
  async generateStorylineInfographic(
    lineKey: string,
    opts: { humanConfirmed?: boolean; confirmationReason?: string } = {},
  ): Promise<
    | { blocked: true; message: string; secretItemIds: string[] }
    | { blocked: false; svg: string; headline: string; highlights: string[]; source: string; decision: string }
  > {
    const base = BASE_URL.replace(/\/$/, '');
    const h = knowledgeHeaders();
    h['Content-Type'] = 'application/json';
    const res = await fetch(`${base}/content-library/storylines/${encodeURIComponent(lineKey)}/infographic`, {
      method: 'POST',
      credentials: 'include',
      headers: h,
      body: JSON.stringify(opts),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 403 && data?.code === 'EGRESS_SECRET_CONFIRMATION_REQUIRED') {
      return {
        blocked: true,
        message: String(data.message ?? '包含商密内容，需人工二次确认'),
        secretItemIds: Array.isArray(data?.gate?.secretItemIds) ? data.gate.secretItemIds.map(String) : [],
      };
    }
    if (!res.ok) {
      throw new Error(data?.message || res.statusText);
    }
    return {
      blocked: false,
      svg: String(data.svg ?? ''),
      headline: String(data.headline ?? ''),
      highlights: Array.isArray(data.highlights) ? data.highlights.map(String) : [],
      source: String(data.source ?? 'deterministic_fallback'),
      decision: String(data?.gate?.decision ?? 'allowed'),
    };
  },
  getStorylineCausality(storylineId: string, signal?: AbortSignal) {
    return knowledgeRequest(`/content-library/storylines/${encodeURIComponent(storylineId)}/causality`, 'GET', signal);
  },
  getConsensus(query: string) {
    const q = new URLSearchParams({ q: query });
    return get(`/consensus?${q}`);
  },
  getTimeline(params: { source?: KnowledgeSourceKind; scopeId?: string } = {}) {
    const q = new URLSearchParams();
    if (params.source) q.set('source', params.source);
    if (params.scopeId) q.set('scopeId', params.scopeId);
    const qs = q.toString();
    return request<KnowledgeViewResponse<KnowledgeTimelineData>>(`/knowledge/timeline${qs ? `?${qs}` : ''}`);
  },
  listNodes(params: { source?: KnowledgeSourceKind; q?: string; limit?: number; offset?: number } = {}) {
    const q = new URLSearchParams();
    if (params.source) q.set('source', params.source);
    if (params.q) q.set('q', params.q);
    if (params.limit) q.set('limit', String(params.limit));
    if (params.offset) q.set('offset', String(params.offset));
    const qs = q.toString();
    return request<KnowledgeViewResponse<{ items: KnowledgeNodeItem[]; total: number; limit: number; offset: number }>>(
      `/knowledge/nodes${qs ? `?${qs}` : ''}`,
    );
  },
  getNodeDetail(id: string, kind: KnowledgeSourceKind, scopeId?: string) {
    const q = new URLSearchParams({ kind });
    if (scopeId) q.set('scopeId', scopeId);
    return request<KnowledgeViewResponse<KnowledgeNodeItem>>(`/knowledge/nodes/${encodeURIComponent(id)}?${q}`);
  },
  setDocumentPin(id: string, pinned: boolean) {
    return get(`/documents/${encodeURIComponent(id)}/pin`, 'PATCH', { pinned });
  },
  /** 软删除文档节点（assets.is_deleted），知识库各视图不再展示，数据保留。 */
  deleteDocument(id: string) {
    return get<{ data: { id: string; deleted: boolean } }>(`/documents/${encodeURIComponent(id)}`, 'DELETE');
  },
  listRegistryEntries(params: { kind?: 'axis' | 'topic' | 'entity'; state?: string; q?: string } = {}) {
    const q = new URLSearchParams();
    if (params.kind) q.set('kind', params.kind);
    if (params.state) q.set('state', params.state);
    if (params.q) q.set('q', params.q);
    const qs = q.toString();
    return get<RegistryEntryItem[]>(`/registry/entries${qs ? `?${qs}` : ''}`);
  },
  createRegistryEntry(body: { kind: 'axis' | 'topic' | 'entity'; name: string; axis?: 'people' | 'projects' | 'knowledge'; state?: 'candidate' | 'confirmed' }) {
    return get(`/registry/entries`, 'POST', body);
  },
  decideRegistryEntry(id: string, state: 'confirmed' | 'rejected') {
    return get(`/registry/entries/${encodeURIComponent(id)}/decision`, 'PATCH', { state });
  },
  addRegistryAlias(id: string, alias: string) {
    return get(`/registry/entries/${encodeURIComponent(id)}/aliases`, 'POST', { alias });
  },
  getIngestProgress(signal?: AbortSignal) {
    return knowledgeRequest<IngestProgressData>('/knowledge/ingest/progress', 'GET', signal);
  },
  getIngestDaily(days = 30, signal?: AbortSignal) {
    return knowledgeRequest<DailyIngestRow[]>(`/knowledge/ingest/daily?days=${days}`, 'GET', signal);
  },
  getIngestPins(limit = 50, offset = 0) {
    return request<IngestPinRow[]>(`/knowledge/ingest/pins?limit=${limit}&offset=${offset}`);
  },
  getIngestFailures(limit = 50, offset = 0, signal?: AbortSignal) {
    return knowledgeRequest<IngestFailureRow[]>(`/knowledge/ingest/failures?limit=${limit}&offset=${offset}`, 'GET', signal);
  },
  getPendingResplits() {
    return get<unknown[]>('/quality/resplits');
  },
  getPivot,
  getCapabilityMatrix(workspaceId?: string, signal?: AbortSignal) {
    const query = workspaceId ? '?' + new URLSearchParams({ workspaceId }) : '';
    return knowledgeRequest<CapabilityMatrix>(
      '/content-library/matrix/capability-project' + query,
      'GET',
      signal,
    );
  },
  getQcDaily(days = 14, workspaceId?: string, signal?: AbortSignal) {
    const q = new URLSearchParams({ days: String(days) });
    if (workspaceId) q.set('workspaceId', workspaceId);
    return knowledgeRequest<{ dimensions: QcDimensionDef[]; days: QcDay[] }>(
      '/content-library/qc/daily?' + q,
      'GET',
      signal,
    );
  },
  getQcHistory(days = 30, signal?: AbortSignal) {
    return knowledgeRequest<{ history: QcHistorySummary; goldStandards: GoldStandardItem[] }>(
      `/content-library/qc/history?days=${days}`, 'GET', signal,
    );
  },
  upsertGoldStandard(body: {
    kind: 'storyline' | 'document' | 'synthesis';
    targetId: string;
    title: string;
    expectedScore?: number | null;
    expectedTier?: 'high' | 'mid' | 'low' | null;
    rubricNotes?: string | null;
    tags?: string[];
  }) {
    return get<GoldStandardItem>('/qc/gold-standards', 'POST', body);
  },
  deleteGoldStandard(id: string) {
    return get<{ ok: boolean }>(`/qc/gold-standards/${encodeURIComponent(id)}`, 'DELETE');
  },
  runQc(workspaceId?: string) {
    return knowledgeRequest<QcDay>(
      '/content-library/qc/run' + (workspaceId ? '?' + new URLSearchParams({ workspaceId }) : ''),
      'POST',
    );
  },
  getCell(capabilityId: string, projectKey: string, workspaceId?: string, signal?: AbortSignal) {
    const q = new URLSearchParams({ capabilityId, projectKey });
    if (workspaceId) q.set('workspaceId', workspaceId);
    return knowledgeRequest<MatrixCell & { documents: CellDocument[] }>(
      `/content-library/matrix/cell?${q}`,
      'GET',
      signal,
    );
  },
};
