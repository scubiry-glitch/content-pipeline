import type { SubjectIdentity } from './subjectIdentity';
import type { FollowData, Impact, Clarification, History, SubjectKind } from './scopeFollow';
import type { MeetingArchiveStatus } from '../prototype/meeting/ArchiveOverview';
import { SseStreamReader } from '../components/expert-chat/sseParser';
// Meeting Notes API client — 薄封装 fetch 调用 /api/v1/meeting-notes/*
// 样式与既有 api/contentLibrary 类（实为直接 fetch）一致

export type MeetingRunMode = 'multi-axis' | 'claude-cli' | 'api-oneshot' | 'staged';
import type { TensionSourceReview } from '../../../api/src/modules/meeting-notes/l3/tensionSourceReview';
import { currentDecisionText, isObjectPlaceholder } from '../../../api/src/modules/meeting-notes/parse/narrativeText';

type StageMetrics = { status?: string; error?: string; durationMs?: number };

export interface StagedRunReport {
  runId: string;
  mode: MeetingRunMode;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  qualityGate?: {
    level: 'ok' | 'review' | 'error' | 'skipped' | 'source_limited';
    checks: Record<'title' | 'participants' | 'topics' | 'tensions' | 'beliefs', {
      state: 'passed' | 'needs_review' | 'not_observed' | 'insufficient_source' | 'read_error' | 'skipped';
    }>;
    repair?: { attempted: boolean; accepted: number; failed: boolean } | null;
  };
  staged: {
    stage0?: StageMetrics & { turnCount?: number; segmentCount?: number };
    stage1?: StageMetrics & { segments?: number; nodes?: number; relations?: number; failedSegments?: number; calls?: number };
    stage15?: StageMetrics & { peopleResolved?: number; peopleUnresolved?: number };
    stage2?: StageMetrics & { candidates?: number; edges?: number; skipped?: string | null; errors?: string[] };
    stage3?: StageMetrics & { groups?: number; failedGroups?: number };
    stage4?: StageMetrics & {
      quoteHitRate?: number | null;
      droppedNodes?: number;
      droppedFields?: number;
      droppedRelations?: number;
      qualityReport?: {
        quotes?: { hitRate?: number | null };
        dropped?: { nodes?: number; fields?: number; relations?: number };
      };
    };
    stage5?: StageMetrics & { analysis?: string; narrative?: string };
  } | null;
}

export interface ProfileSourcesCatalog {
  linkedExpertId?: string | null;
  linkedPersonId?: string | null;
  linkedPersonName?: string | null;
  domainCode?: string | null;
  level?: string | null;
  meetings: Array<{ id: string; title: string; date: string | null; hasAnalysis: boolean }>;
  knowledgeSources: Array<{
    id: string;
    sourceType: string;
    title: string;
    summary: string | null;
    assetId: string | null;
    createdAt: string | null;
  }>;
  workspaceDocs: Array<{ id: string; title: string; type: string; createdAt: string | null }>;
}

export type ExpertImportPreviewResult =
  | {
      ok: true;
      dryRun: true;
      willOverwrite: boolean;
      crossWorkspace: boolean;
      workspaceId: string | null;
      workspaceName: string | null;
      existing: {
        expert_id: string;
        name: string;
        domain: string[];
        persona: any;
        method: any;
        emm: { critical_factors: string[]; factor_hierarchy: Record<string, number>; veto_rules: string[] };
        output_schema: { format: string; sections: any[]; rubrics: { dimension: string; levels: any[] }[] };
        signature_phrases: string[];
        anti_patterns: string[];
        display_metadata: any;
        updated_at: string;
        workspace_id: string | null;
        workspace_name: string | null;
      } | null;
      preview: {
        expert_id: string;
        name: string;
        domain: string[];
        persona: any;
        method: any;
        emm: { critical_factors: string[]; factor_hierarchy: Record<string, number>; veto_rules: string[] };
        output_schema: { format: string; sections: any[]; rubrics: { dimension: string; levels: any[] }[] };
        signature_phrases: string[];
        anti_patterns: string[];
        display_metadata: any;
      };
      domainCode: string;
      domainName: string;
      level: 'senior' | 'domain';
    }
  | {
      ok: true;
      dryRun: false;
      wasOverwrite: boolean;
      crossWorkspace: boolean;
      workspaceId: string | null;
      workspaceName: string | null;
      expert_id: string;
      domainCode: string;
      domainName: string;
      level: 'senior' | 'domain';
    };

export interface MeetingTodayItem {
  id: string;
  text: string;
  meetingId: string | null;
  owner: string | null;
  date: string;
}

export type MeetingTodayBucket = 'due' | 'overdue' | 'unresolved' | 'judgments';

export interface MeetingTodayStats {
  meta: import('../shared/viewMeta').ViewMeta;
  commitments?: { total: number; dueThisWeek: number; overdue: number };
  openQuestions?: { total: number; longUnresolved: number };
  newJudgments?: { total: number };
  previews?: Record<MeetingTodayBucket, MeetingTodayItem[]>;
}

const API_BASE = '/api/v1/meeting-notes';

// Fastify 4 默认对 Content-Type: application/json 的 DELETE / 空 POST 校验 body 非空，
// 否则抛 FST_ERR_CTP_EMPTY_JSON_BODY (400)。所以无 body 时只发认证头，不带 Content-Type。
const authHeader = (): Record<string, string> => {
  const headers: Record<string, string> = {};
  try {
    const bearer = typeof localStorage !== 'undefined' ? localStorage.getItem('cp_bearer_token') : null;
    if (bearer) {
      headers.Authorization = `Bearer ${bearer}`;
      return headers;
    }
  } catch { /* ignore */ }
  headers['X-API-Key'] = (import.meta as any).env?.VITE_API_KEY || 'dev-api-key';
  return headers;
};
const jsonHeaders = () => ({
  ...authHeader(),
  'Content-Type': 'application/json',
});

/**
 * 把响应体附到 Error.message + 暴露 code，让调用方能 parse 后端的 4xx code 字段。
 * 不破坏现有 catch (e) { e.message }，只是 message 更长 / 多了 (e as any).code。
 */
async function throwHttpError(method: string, path: string, r: Response): Promise<never> {
  let bodyText = '';
  let bodyJson: any = null;
  try {
    bodyText = await r.text();
    if (bodyText) bodyJson = JSON.parse(bodyText);
  } catch { /* not JSON */ }
  const code = bodyJson?.code as string | undefined;
  const msg = bodyJson?.message as string | undefined;
  const summary = msg ?? bodyText ?? r.statusText;
  const err = new Error(`${method} ${path} → ${r.status}${code ? ` [${code}]` : ''}: ${summary}`);
  (err as any).status = r.status;
  (err as any).code = code;
  (err as any).body = bodyJson ?? bodyText;
  throw err;
}

async function jget<T>(path: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(`${API_BASE}${path}`, { headers: authHeader(), credentials: 'include', signal });
  if (!r.ok) await throwHttpError('GET', path, r);
  return r.json();
}

async function jpost<T>(path: string, body?: any, key?: string): Promise<T> {
  const hasBody = body !== undefined && body !== null;
  const r = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: key ? { ...jsonHeaders(), 'Idempotency-Key': key } : hasBody ? jsonHeaders() : authHeader(),
    body: hasBody ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) await throwHttpError('POST', path, r);
  return r.json();
}

async function jdelete<T>(path: string): Promise<T> {
  const r = await fetch(`${API_BASE}${path}`, { method: 'DELETE', credentials: 'include', headers: authHeader() });
  if (!r.ok) throw new Error(`DELETE ${path} → ${r.status}`);
  return r.json();
}

async function jput<T>(path: string, body?: any): Promise<T> {
  const hasBody = body !== undefined && body !== null;
  const r = await fetch(`${API_BASE}${path}`, {
    method: 'PUT',
    credentials: 'include',
    headers: hasBody ? jsonHeaders() : authHeader(),
    body: hasBody ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) await throwHttpError('PUT', path, r);
  return r.json();
}

// ========== Parse / Axes ==========

export interface MergeCandidate {
  id: string;
  targetEntityId: string;
  sourceEntityId: string;
  entityType: string;
  similarity: number;
  status: string;
  createdAt: string;
  targetName: string | null;
  sourceName: string | null;
}
export interface UnresolvedMention {
  rosterReview?: { meetings: number; reason: string };
  id: string;
  meetingId: string | null;
  meetingTitle?: string | null;
  workspaceId?: string | null;
  rawName: string;
  normalizedName: string;
  occurrences: number;
  status: string;
  resolution?: string | null;
  resolvedPersonId?: string | null;
  matchTier?: string | null;
  candidates?: Array<{ id: string; name: string; tier: string; score: number }>;
  snippet?: string | null;
  createdAt: string;
}
export interface BindMentionResult {
  ok: boolean;
  personId: string;
  meetingId: string | null;
  aliasAdded: string | null;
  scope: 'workspace' | 'meeting' | 'none';
  conflictWith?: string[];
  alsoResolved: number;
}
export interface PeopleMergeCandidate {
  id: string;
  workspaceId: string | null;
  tier: string;
  score: number;
  status: string;
  evidence: { targetName?: string; sourceName?: string; via?: string; coPresent?: string[]; auto?: boolean; target?: string; source?: string };
  llmVerdict: string | null;
  llmReason: string | null;
  a: { id: string; name: string; aliases: string[]; kind: string | null };
  b: { id: string; name: string; aliases: string[]; kind: string | null };
}
export interface PeopleMergeLogRow {
  id: string;
  target_id: string;
  source_id: string;
  method: string;
  reason: string | null;
  created_at: string;
  undone_at: string | null;
  source_name: string | null;
  target_name: string | null;
}

export interface SuggestionChoice {
  id: string; meetingId: string; scopeId: string; kind: 'project' | 'client'; rank: number;
}

export interface ScopeSuggestion extends SuggestionChoice {
  meetingTitle: string | null;
  meetingDate: string | null;
  scopeName: string;
  reasons: { text: string }[];
}

type ResponseView<T> = { data: T; meta: import('../shared/viewMeta').ViewMeta };
type ScopeKindReview = 'project' | 'client';
type AnalysisStatus = {
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'missing';
  runId: string | null;
  stale: boolean;
};
type Summary = { id: string; name: string };
type MeetingSummary = { meetingId: string; title: string; meetingDate: string | null };
export type ScopeAction = {
  kind: ScopeKindReview;
  action: 'assign' | 'replace' | 'accept' | 'reject' | 'defer' | 'resume';
  suggestionId?: string;
};
export type ScopeDecision = ScopeAction & {
  scopeId?: string;
  reviewVersion: string;
  expectedProjectId?: string;
  reasonCode?:
    | 'confirmed_work'
    | 'only_mentioned'
    | 'shared_team'
    | 'handover'
    | 'insufficient_evidence'
    | 'other';
};
type ReviewState = {
  reviewVersion: string;
  deferredKinds: ScopeKindReview[];
  bindings: {
    scopeId: string;
    name: string;
    kind: ScopeKindReview;
    origin: 'manual' | 'automatic' | 'unknown';
    locked: boolean;
  }[];
};
type ScopeReview = ReviewState & {
  sourceTitles?: Record<string, string>;
  meeting: MeetingSummary;
  analysis: AnalysisStatus;
  allowedActions: ScopeAction[];
  conflicts: { code: string; suggestionIds: string[]; evidenceIds: string[] }[];
  suggestions: {
    kind: ScopeKindReview;
    id: string;
    scopeId: string;
    name: string;
    rank: number;
    score: number;
    reasons: { signal: string; text: string; weight: number }[];
    evidenceIds: string[];
  }[];
  evidence: {
    id: string;
    meetingId: string;
    sourceId: string;
    type: string;
    anchors: number[];
    occurredAt: string | null;
    excerpt: string | null;
    stance: string;
  }[];
};
type Inbox = {
  counts: Record<string, number>;
  total: number;
  limit: number;
  offset: number;
  items: (MeetingSummary & {
    analysis: AnalysisStatus;
    project: Summary | null;
    clients: Summary[];
    pending: Record<ScopeKindReview, number>;
    recommended?: {kind: ScopeKindReview; name:string}[];
    flags: string[];
    deferredKinds: ScopeKindReview[];
  })[];
};
export const meetingNotesApi = {
  subjects: (kind: SubjectKind, q: string, offset: number, signal: AbortSignal) =>
    jget<ResponseView<{total:number;items:(Summary & {aliases:string[];identity?:SubjectIdentity})[]}>>(
      '/subjects?' + new URLSearchParams({kind, q, offset:String(offset)}), signal),
  scopeRecommendations: (id: string, signal: AbortSignal) =>
    jget<ResponseView<{reviewVersion:string; sourceTitles?:Record<string,string>; state:'ok'|'paused'|'empty'; items:{
      kind:ScopeKindReview; scopeId:string;name:string;rank:number;score:number;reasons:string[];sources:string[]
    }[]}>>('/meetings/' + id + '/scope-recommendations',signal),
  scopeInbox: (filter: string, q: string, offset: number, signal: AbortSignal) =>
    jget<ResponseView<Inbox>>(
      '/scope-inbox?' + new URLSearchParams({ filter, q, offset: String(offset) }),
      signal,
    ),
  handover: (id:string, body:{action:'transfer';meetingId:string;from:string;to:string;effective:string}|{action:'withdraw';eventId:string}, key:string) =>
    jpost<ResponseView<{id:string}>>('/commitments/'+encodeURIComponent(id)+'/handover',body,key),
  scopeFollowUp: (id: string, signal: AbortSignal, scopeId?: string | null, commitmentId?: string) => {
    const query = new URLSearchParams();
    if (scopeId) query.set('scopeId', scopeId);
    if (commitmentId) query.set('commitmentId', commitmentId);
    return jget<ResponseView<FollowData>>('/meetings/' + id + '/scope-follow-up' + (query.size ? '?' + query : ''), signal);
  },
  scopeImpact: (id: string, signal: AbortSignal) =>
    jget<ResponseView<Impact>>('/scope-decisions/' + id + '/impact', signal),
  clarifyScope: (id: string, body: Clarification, key: string) =>
    jpost<ResponseView<{ id: string; version: number }>>('/scope-decisions/' + id + '/clarifications', body, key),
  subjectHistory: (id: string, kind: SubjectKind, asOf: string, signal: AbortSignal) =>
    jget<ResponseView<History>>('/subjects/' + id + '/history?' + new URLSearchParams({kind,...(asOf ? {asOf} : {})}), signal),
  scopeReview: (id: string, signal: AbortSignal) =>
    jget<ResponseView<ScopeReview>>('/meetings/' + id + '/scope-review', signal),
  scopeDecision: (id: string, d: ScopeDecision, key: string) =>
    jpost<
      ResponseView<
        ReviewState & { decisionId: string; meetingId: string; action: string; feedback: 'disabled' | 'queued' }
      >
    >('/meetings/' + id + '/scope-decisions', d, key),
  archiveStatus: () => jget<MeetingArchiveStatus>('/archive/status'),
  scopeCandidates: (signal: AbortSignal) => jget<{ items: {id: string; name: string; kind: 'project'|'client'; parentId: string|null; meetings: string[];preview?:{sources:number;eligible:number;skipped:number}}[] }>('/scope-candidates', signal),
  decideCandidate: (id: string, action: string, scopeId?: string) =>
    jpost<{ok:true;bound?:number;skipped?:number}>(`/scope-candidates/${id}/decide`, {action, scopeId}),
  /** 手动重算新分组候选：抽取受每日上限约束，没新会议时只重新聚合；模型中断时带 error，已抽取的仍有效 */
  refreshScopeCandidates: () =>
    jpost<{ extracted: number; candidates: number; error?: string }>('/scope-candidates/refresh', {}),
  pendingSuggestions: (offset: number, signal: AbortSignal) =>
    jget<{ items: ScopeSuggestion[]; meetings: number; suggestions?: number }>(`/scope-suggestions?limit=25&offset=${offset}`, signal),
  pendingSuggestionSelection: () => jget<{ items: SuggestionChoice[] }>('/scope-suggestions/selection'),
  replacementScopes: (kind: SuggestionChoice['kind'], signal: AbortSignal) =>
    jget<{ items: {id: string; name: string; parentName: string | null}[] }>(`/scope-suggestions/targets?kind=${kind}`, signal),
  replaceSuggestion: (id: string, scopeId: string) => jpost(`/scope-suggestions/${id}/replace`, { scopeId }),
  decideSuggestionBatch: (ids: string[], action: 'accept' | 'reject') =>
    jpost<{processed: number; skipped: number}>('/scope-suggestions/batch', { ids, action }),
  decideSuggestion: (id: string, action: 'accept' | 'reject') =>
    jpost(`/scope-suggestions/${id}/${action}`),
  /** 手动重算待确认建议（来源记 manual，不动人工决定过的）；不传 meetingIds 则算整个工作区 */
  refreshScopeSuggestions: (meetingIds?: string[]) =>
    jpost<{ meetings: number; suggested: number; written: number; removed: number }>(
      '/scope-suggestions/refresh', meetingIds ? { meetingIds } : {}),
  /** 当前工作区的跟进统计与明细。自然周以用户所在时区为准。 */
  getTodayStats: (timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone) =>
    jget<MeetingTodayStats>(`/today/stats?timeZone=${encodeURIComponent(timeZone)}`),

  getTodayFollowUps: (params: { bucket: MeetingTodayBucket; timeZone: string; offset: number; limit: number }, signal?: AbortSignal) => {
    const { bucket, timeZone, offset, limit } = params;
    const query = new URLSearchParams({ bucket, timeZone, offset: String(offset), limit: String(limit) });
    return jget<{
      items: MeetingTodayItem[]; total: number; meta: import('../shared/viewMeta').ViewMeta;
    }>(`/today/follow-ups?${query}`, signal);
  },

  /** 当前工作区最近完成解析的五场会议，按完成时间倒序，补跑不重复。 */
  getRecentMeetings: () =>
    jget<{
      items: Array<{ id: string; title: string | null; finishedAt: string }>;
      meta: import('../shared/viewMeta').ViewMeta;
    }>('/today/recent'),

  // Meeting-level
  parseMeeting: (assetId: string) => jpost<any>('/ingest/parse', { assetId }),
  uploadMeetingTask: async (
    file: File,
    mode: MeetingRunMode | 'auto',
    options: { important?: boolean; autoParse?: boolean; scopeIds?: string[] } = {},
  ): Promise<{
    import: { assetIds: string[]; errorMessage?: string | null };
    runs: Array<{ id: string; assetId: string; mode: MeetingRunMode }>;
    duplicateOf?: string;
    /** 上传时一并绑定的分组（在分析入队之前完成） */
    scopeBindings?: { bound: string[]; failed: string[] };
  }> => {
    const form = new FormData();
    form.append('mode', mode);
    if (options.important) form.append('important', 'true');
    if (options.autoParse === false) form.append('autoParse', 'false');
    // 字段须在 file 之前，服务端读取文件流时才拿得到
    if (options.scopeIds?.length) form.append('scopeIds', JSON.stringify(options.scopeIds));
    form.append('file', file);
    const path = '/sources/upload-task';
    const response = await fetch(API_BASE + path, {
      method: 'POST', headers: authHeader(), credentials: 'include', body: form,
    });
    if (!response.ok) return throwHttpError('POST', path, response);
    return response.json();
  },
  /** 列最近 meetings（assets WHERE type='meeting_note' OR metadata?'meeting_kind'），含 title / meeting_kind / last_run / scope_bindings */
  listMeetings: (q: { limit?: number; status?: 'active' | 'archived' | 'all'; cursor?: string } = {}, signal?: AbortSignal) => {
    const qs = new URLSearchParams(
      Object.entries(q).reduce((acc: Record<string, string>, [k, v]) => {
        if (v !== undefined && v !== null && String(v) !== '') acc[k] = String(v);
        return acc;
      }, {}),
    ).toString();
    return jget<{ items: any[]; nextCursor?: string | null; libraryRuns?: any[]; meta?: import('../shared/viewMeta').ViewMeta }>(`/meetings${qs ? '?' + qs : ''}`, signal);
  },
  getMeetingAxes: (id: string) => jget<any>(`/meetings/${id}/axes`),
  getMeetingDetail: async (id: string, view: 'A' | 'B' | 'C' = 'A') => {
    const detail = await jget<any>(`/meetings/${id}/detail?view=${view}`);
    if (view !== 'A' || detail?.analysis?.meetingId !== id) return detail;
    const minutes = detail.analysis.sections?.find((section: { id: string }) => section.id === 'minutes');
    // Older servers send the stored placeholder. The same meeting's axes already carry the decisions.
    if (isObjectPlaceholder(minutes?.body?.decision)) {
      const axes = await jget<any>(`/meetings/${id}/axes`).catch(() => null);
      const decision = axes?.meetingId === id && Array.isArray(axes.projects?.decisions)
        ? currentDecisionText(axes.projects.decisions)
        : '本场决议暂时无法读取。';
      minutes.body = { ...minutes.body, decision };
    }
    return detail;
  },

  // Compute / Runs
  // mode 缺省 / 'multi-axis' → 同步多次小 LLM 调用（受火山 RPM 限流影响）
  // 其他模式异步入 mn_runs，返回 { runId, async: true }
  computeAxis: (body: {
    meetingId?: string;
    scope?: any;
    axis: string;
    subDims?: string[];
    replaceExisting?: boolean;
    mode?: MeetingRunMode;
  }) =>
    jpost<{ ok: boolean; async?: boolean; runId?: string; mode?: string; results?: any }>(
      '/compute/axis',
      body,
    ),

  /** GET /config/axis-recompute — 读 run-routing.json 里 axis_recompute 段，渲染 mode 选择项 */
  getAxisRecomputeConfig: () =>
    jget<{
      default_mode: MeetingRunMode | string;
      modes: Array<MeetingRunMode | string>;
      presets: Record<string, { default_mode?: string }>;
    }>('/config/axis-recompute'),

  /**
   * 跨轴线索：当前 axis 上的问题在其他 axis 的真实映射（基于 mn_*.row 实算）。
   * 替换 _axisShared.tsx 写死的 mock。返回空 items 时前端显示"本会议无跨轴线索"。
   */
  getCrossAxisClues: (id: string, axis: 'people' | 'projects' | 'knowledge' | 'meta') =>
    jget<{
      items: Array<{
        targetAxis: string;
        label: string;
        detail: string;
        count: number;
        to: string;
        anchor?: { kind: string; ids: string[] };
      }>;
    }>(`/meetings/${id}/cross-axis-clues?axis=${axis}`),

  /**
   * 跨 mn_*.text 字段的全文搜索（含转写 metadata.parse_segments 兜底）。
   * 用途：会议中被称呼但非发言人的角色（张总/刘总等）追踪，或任意关键词原文搜索。
   * snippet 是 keyword 前后 ~80 字的上下文。
   */
  grepMeeting: (id: string, q: string, limit = 50) =>
    jget<{
      items: Array<{
        axis: string;
        table: string;
        id: string;
        kind?: string;
        snippet: string;
        person_id?: string;
        person_name?: string;
      }>;
      q: string;
      totalLimit: number;
    }>(`/meetings/${id}/grep?q=${encodeURIComponent(q)}&limit=${limit}`),

  /**
   * scope 级 cross-axis-clues：聚合该 scope 下所有 meeting。
   * 用于 /meeting/axes/* 这种 axis 聚合页（不绑特定 meeting）。
   * scopeId 缺省时跨全库。
   */
  getCrossAxisCluesByScope: (params: { axis: 'people' | 'projects' | 'knowledge' | 'meta'; scopeKind?: string; scopeId?: string }) => {
    const qs = new URLSearchParams();
    qs.set('axis', params.axis);
    if (params.scopeKind) qs.set('scopeKind', params.scopeKind);
    if (params.scopeId) qs.set('scopeId', params.scopeId);
    return jget<{
      items: Array<{
        targetAxis: string;
        label: string;
        detail: string;
        count: number;
        to: string;
        anchor?: { kind: string; ids: string[] };
      }>;
    }>(`/cross-axis-clues?${qs.toString()}`);
  },

  enqueueRun: (body: {
    scope: any;
    axis: string;
    subDims?: string[];
    preset?: string;
    strategy?: string;
    triggeredBy?: string;
    /**
     * Step 2 用户为不同会议纪要角色指定的真实专家 id 列表。
     * 后端 dispatchPlan 会按真实专家展开 expert slot，axis computer 在 LLM
     * system prompt 顶部注入这位/这些专家的 persona。
     */
    expertRoles?: { people?: string[]; projects?: string[]; knowledge?: string[] };
    /**
     * 生成模式：
     * - 'multi-axis'（默认）：原 16 轴 LLM 循环
     * - 'claude-cli'：spawn 一次 claude -p，prompt 里把转写 + schema + 专家 personas + 装饰指令一起喂进去
     * - 'staged'：分阶段抽取、校验、跨会议对齐、解读和渲染
     * - 'api-oneshot'：与 'claude-cli' 同拓扑（一次出 16 轴 JSON），但走 Node 进程内 SDK 直连 LLM API
     *   （services/llm.ts 多 provider 路由），无需 claude 二进制 / 没有 session 概念
     */
    mode?: MeetingRunMode;
  }) => {
    // 后端 router L605 要求 scope.kind 全小写 ['library','project','client','topic','meeting']
    // 多个调用点历史上传 'MEETING'/'PROJECT' 会触发 400 · 这里统一 normalize
    const scope = body.scope && typeof body.scope === 'object' && 'kind' in body.scope
      ? { ...body.scope, kind: typeof body.scope.kind === 'string' ? body.scope.kind.toLowerCase() : body.scope.kind }
      : body.scope;
    return jpost<{ ok: boolean; runId?: string; reason?: string }>('/runs', { ...body, scope });
  },
  listRuns: (q: { scopeKind?: string; scopeId?: string; axis?: string; module?: string; state?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams(Object.entries(q).reduce((acc: Record<string, string>, [k, v]) => {
      if (v !== undefined) acc[k] = String(v);
      return acc;
    }, {})).toString();
    return jget<{ items: any[] }>(`/runs${qs ? '?' + qs : ''}`);
  },
  getRun: async (id: string) => {
    const run = await jget<any>(`/runs/${id}`);
    return {
      ...run,
      // Backward compatibility: frontend polling reads `progress` / `error`,
      // while backend returns `progressPct` / `errorMessage`.
      progress: run?.progress ?? run?.progressPct ?? 0,
      error: run?.error ?? run?.errorMessage ?? null,
    };
  },
  getStagedRunReport: (id: string) => jget<StagedRunReport>(`/runs/${encodeURIComponent(id)}/staged-report`),
  cancelRun: (id: string) => jpost<{ success?: boolean }>(`/runs/${id}/cancel`),

  // Versions
  listVersions: (scopeKind: string, axis: string, scopeId?: string, limit = 20) => {
    const qs = scopeId ? `?scopeId=${encodeURIComponent(scopeId)}&limit=${limit}` : `?limit=${limit}`;
    return jget<{ items: any[] }>(`/versions/${scopeKind}/${axis}${qs}`);
  },
  diffVersions: (a: string, b: string) => jget<any>(`/versions/${a}/diff?vs=${b}`),

  /**
   * 主动写一份 axis 快照（"临时版本/备份"）。
   * AxisRegeneratePanel 在弹危险确认弹窗时调用，用户输入"重算"+勾选确认前先把现有数据备份成 vN。
   * 后端会写一行 mn_runs（triggered_by='manual', metadata.kind='manual_snapshot'）作为 FK 锚点，
   * 然后 versionStore.snapshot 自动算 vN + diff_vs_prev 入 mn_axis_versions。
   */
  createVersion: (body: { scopeKind: string; scopeId: string | null; axis: string; label?: string }) =>
    jpost<{
      versionId: string;
      versionLabel: string;
      prevVersionId: string | null;
      diff: { added: string[]; changed: string[]; removed: string[] };
      runId: string;
      sizeBytes: number;
      meetingCount: number;
      warning?: string;
    }>('/versions', body),

  // F12 · scope 级角色演化（多场会议漂移）
  getScopeRoleTrajectory: (scopeId: string) =>
    jget<{
      items: Array<{
        person_id: string;
        canonical_name: string;
        role: string | null;
        org: string | null;
        points: Array<{
          meeting_id: string;
          meeting_title: string;
          occurred_at: string;
          role_label: string;
          confidence: number;
        }>;
      }>;
    }>(`/scopes/${scopeId}/role-trajectory`),

  /**
   * 列出该会议被绑定到的 scopes（project/client/topic/library）。
   * Participants 手动合并到"项目人物"的 UI 用：拿到 project scope 后再去
   * /scopes/:scopeId/people 取合并候选。
   */
  getMeetingScopeBindings: (id: string) =>
    jget<{
      items: Array<{
        scopeId: string;
        kind: 'library' | 'project' | 'client' | 'topic' | 'meeting';
        name: string;
        slug: string;
        bound_at: string;
      }>;
    }>(`/meetings/${id}/scope-bindings`),

  // F11 · 人物管理（改名 + alias 历史映射）
  listScopePeople: (scopeId: string) =>
    jget<{
      items: Array<{
        id: string;
        canonical_name: string;
        aliases: string[];
        role: string | null;
        org: string | null;
        commitment_count: number;
        created_at: string;
        updated_at: string;
      }>;
    }>(`/scopes/${scopeId}/people`),

  getPerson: (id: string) =>
    jget<{
      id: string;
      canonical_name: string;
      aliases: string[];
      role: string | null;
      org: string | null;
      /** mn_people.metadata：含 llm_profile（已保存画像）与 expert_export（上次导入专家库的记录） */
      metadata?: Record<string, any> | null;
    }>(`/people/${id}`),

  /**
   * 我在当前工作区花名册里绑定的人物（整合工作台「我是谁」）；未绑定返回 data=null。
   */
  getMyPerson: () =>
    jget<{ data: { personId: string; canonicalName: string; aliases: string[] } | null; meta: import('../shared/viewMeta').ViewMeta }>('/me/person'),

  /** 绑定 / 解除（personId=null）我在当前工作区的人物。人物必须属于当前工作区，否则 404。 */
  setMyPerson: (personId: string | null) =>
    jput<{ data: { personId: string; canonicalName: string; aliases: string[] } | null; meta: import('../shared/viewMeta').ViewMeta }>(
      '/me/person',
      { personId },
    ),

  /** 按姓名 / 别名模糊搜索花名册（含共享库），用于「绑定到哪个人物」的选择。 */
  searchPeople: (q: string, limit = 8) =>
    jget<{ items: Array<{ id: string; canonicalName: string; aliases: string[]; role: string | null; org: string | null }> }>(
      `/people?q=${encodeURIComponent(q)}&limit=${limit}`,
    ),

  /**
   * 合并两个人物：把 fromId 合并到 :id（target 胜出）。
   * 11 张引用表 person_id reassign，source 的 canonical+aliases 并入 target.aliases，
   * 最后 DELETE source 行。整个操作 atomic（plpgsql 函数体隐式 transactional）。
   * dryRun=true 只返回引用计数 + 预览合并后的 aliases。
   */
  mergePeople: (targetId: string, body: { fromId: string; dryRun?: boolean; scopeMeetingId?: string }) =>
    jpost<
      | {
          dryRun: true;
          target: { id: string; canonical_name: string };
          source: { id: string; canonical_name: string };
          refs: Array<{ t: string; n: number }>;
          previewMergedAliases: string[];
        }
      | {
          ok: true;
          target: { id: string; canonical_name: string; aliases: string[]; updated_at: string };
          source: { id: string; canonical_name: string; deleted: true };
          affected: Array<{ table_name: string; rows_reassigned: number; rows_dropped: number }>;
        }
    >(`/people/${targetId}/merge`, body),

  /**
   * 读取上次"保存到人物 metadata"时持久化的画像，没有则 cached:false。
   * Modal 打开时先调这个，命中就直接展示，不必再跑一次 LLM。
   */
  getPersonLLMProfile: (id: string) =>
    jget<
      | { cached: false }
      | {
          cached: true;
          personName: string;
          content: string;
          model: string | null;
          generatedAt: string | null;
          sources: {
            meetings: number;
            commitments: number;
            roleTrajectory: number;
            speechRows: number;
            silenceRows: number;
            biases: number;
            segments: number;
            scopeId: string | null;
          } | null;
          /** 自 generatedAt 之后该人物又参与了多少场新会议；null=后端未能计算 */
          meetingsSinceCache: number | null;
        }
    >(`/people/${id}/llm-profile`),

  /**
   * 基于该人物历史会议轨迹（承诺 / 角色 / 发言 / 沉默 / 偏差 + 原文片段）
   * 喂 LLM 生成一份 markdown 人物画像。AxisPeople · manage tab 的"AI 画像"按钮调用。
   * 后端如果没找到任何历史会议返回 409 NO_HISTORY；LLM 不可达返回 503 LLM_UNAVAILABLE。
   */
  generatePersonLLMProfile: (
    id: string,
    body: { scopeId?: string; persist?: boolean } = {},
  ) =>
    jpost<{
      content: string;
      model: string;
      usage: { inputTokens?: number; outputTokens?: number } | null;
      generatedAt: string;
      sources: {
        meetings: number;
        commitments: number;
        roleTrajectory: number;
        speechRows: number;
        silenceRows: number;
        biases: number;
        segments: number;
        scopeId: string | null;
      };
      promptChars: number;
    }>(
      `/people/${id}/llm-profile${body.scopeId ? `?scopeId=${encodeURIComponent(body.scopeId)}` : ''}`,
      { persist: body.persist ?? false },
    ),

  getPersonProfileSources: (id: string, q?: string) =>
    jget<ProfileSourcesCatalog>(
      `/people/${encodeURIComponent(id)}/profile-sources${q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`,
    ),

  getExpertProfileSources: (expertId: string, q?: string) =>
    jget<ProfileSourcesCatalog>(
      `/experts/${encodeURIComponent(expertId)}/profile-sources${q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`,
    ),

  /**
   * 流式生成人物画像（SSE），支持传入选中的会议清单、专家知识材料与知识库文档。
   */
  streamPersonLLMProfile: async (
    id: string,
    body: {
      scopeId?: string;
      persist?: boolean;
      meetingIds?: string[];
      expertId?: string;
      knowledgeSourceIds?: string[];
      assetIds?: string[];
    } = {},
    callbacks: {
      onMeta?: (meta: {
        sources: {
          meetings: number;
          commitments: number;
          roleTrajectory: number;
          speechRows: number;
          silenceRows: number;
          biases: number;
          segments: number;
          documents?: number;
          scopeId: string | null;
        };
        promptChars: number;
      }) => void;
      onDelta?: (delta: string) => void;
      onFallback?: (info: { from: string; to: string; label: string; model: string; reason: string }) => void;
    } = {},
    signal?: AbortSignal,
  ) => {
    const path = `/people/${id}/llm-profile/stream${body.scopeId ? `?scopeId=${encodeURIComponent(body.scopeId)}` : ''}`;
    const r = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: { ...jsonHeaders(), Accept: 'text/event-stream' },
      body: JSON.stringify({
        persist: body.persist ?? false,
        meetingIds: body.meetingIds,
        expertId: body.expertId,
        knowledgeSourceIds: body.knowledgeSourceIds,
        assetIds: body.assetIds,
      }),
      signal,
    });
    if (!r.ok) await throwHttpError('POST', path, r);
    if (!r.body) throw new Error('流式响应体为空');

    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    const sse = new SseStreamReader();
    let donePayload: {
      content: string;
      model: string;
      usage: { inputTokens?: number; outputTokens?: number } | null;
      generatedAt: string;
      sources: {
        meetings: number;
        commitments: number;
        roleTrajectory: number;
        speechRows: number;
        silenceRows: number;
        biases: number;
        segments: number;
        documents?: number;
        scopeId: string | null;
      };
      promptChars: number;
    } | null = null;
    let streamErr: { code?: string; message?: string } | null = null;

    const handleFrame = (f: { event: string; data: any }) => {
      if (f.event === 'meta' && f.data) {
        callbacks.onMeta?.(f.data);
      } else if (f.event === 'fallback' && f.data) {
        callbacks.onFallback?.(f.data);
      } else if (f.event === 'delta' && typeof f.data?.delta === 'string') {
        callbacks.onDelta?.(f.data.delta);
      } else if (f.event === 'done' && f.data) {
        donePayload = f.data;
      } else if (f.event === 'error') {
        streamErr = { code: f.data?.code, message: f.data?.message || '生成失败' };
      }
    };

    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const frame of sse.push(decoder.decode(value, { stream: true }))) {
          handleFrame(frame as any);
        }
      }
      for (const frame of sse.flush()) {
        handleFrame(frame as any);
      }
    } finally {
      try { reader.releaseLock(); } catch { /* ignore */ }
    }

    if (streamErr) {
      const err = new Error(streamErr.message || '流式生成失败');
      (err as any).code = streamErr.code;
      throw err;
    }
    if (!donePayload) {
      throw new Error('生成连接提前中断，请点“重试”再试一次。');
    }
    return donePayload;
  },

  /** 从专家管理页按专家维度流式生成画像（合并关联会议纪要 + 专家知识材料 + 知识库文档） */
  streamExpertLLMProfile: async (
    expertId: string,
    body: {
      persist?: boolean;
      meetingIds?: string[];
      knowledgeSourceIds?: string[];
      assetIds?: string[];
    } = {},
    callbacks: {
      onMeta?: (meta: { sources: any; promptChars: number }) => void;
      onDelta?: (delta: string) => void;
      onFallback?: (info: { from: string; to: string; label: string; model: string; reason: string }) => void;
    } = {},
    signal?: AbortSignal,
  ) => {
    const path = `/experts/${encodeURIComponent(expertId)}/llm-profile/stream`;
    const r = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: { ...jsonHeaders(), Accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal,
    });
    if (!r.ok) await throwHttpError('POST', path, r);
    if (!r.body) throw new Error('流式响应体为空');

    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    const sse = new SseStreamReader();
    let donePayload: any = null;
    let streamErr: { code?: string; message?: string } | null = null;

    const handleFrame = (f: { event: string; data: any }) => {
      if (f.event === 'meta' && f.data) callbacks.onMeta?.(f.data);
      else if (f.event === 'fallback' && f.data) callbacks.onFallback?.(f.data);
      else if (f.event === 'delta' && typeof f.data?.delta === 'string') callbacks.onDelta?.(f.data.delta);
      else if (f.event === 'done' && f.data) donePayload = f.data;
      else if (f.event === 'error') streamErr = { code: f.data?.code, message: f.data?.message || '生成失败' };
    };

    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const frame of sse.push(decoder.decode(value, { stream: true }))) handleFrame(frame as any);
      }
      for (const frame of sse.flush()) handleFrame(frame as any);
    } finally {
      try { reader.releaseLock(); } catch { /* ignore */ }
    }
    if (streamErr) {
      const err = new Error(streamErr.message || '流式生成失败');
      (err as any).code = streamErr.code;
      throw err;
    }
    if (!donePayload) throw new Error('生成连接提前中断，请点“重试”再试一次。');
    return donePayload as {
      content: string;
      model: string;
      usage: { inputTokens?: number; outputTokens?: number } | null;
      generatedAt: string;
      sources: {
        meetings: number;
        commitments: number;
        roleTrajectory: number;
        speechRows: number;
        silenceRows: number;
        biases: number;
        segments: number;
        documents?: number;
        scopeId: string | null;
      };
      promptChars: number;
    };
  },

  /** 直接保存前端已审阅好的画像到 mn_people.metadata.llm_profile，无需重跑 LLM */
  savePersonLLMProfile: (
    id: string,
    body: {
      content: string;
      model?: string | null;
      generatedAt?: string | null;
      sources?: {
        meetings: number;
        commitments: number;
        roleTrajectory: number;
        speechRows: number;
        silenceRows: number;
        biases: number;
        segments: number;
        documents?: number;
        scopeId: string | null;
      } | null;
    },
  ) => jput<{ ok: true; generatedAt: string }>(`/people/${id}/llm-profile`, body),

  /**
   * 人物画像导入/更新到 expert_profiles（dryRun=true 返回新旧全字段，dryRun=false 支持 fieldChoices 逐项保留）。
   */
  importPersonAsExpert: (
    id: string,
    body: {
      domainCode: string;
      level: 'senior' | 'domain';
      expertIdSlug?: string;
      dryRun?: boolean;
      profileContent?: string;
      fieldChoices?: Record<string, 'old' | 'new'>;
    },
  ) => jpost<ExpertImportPreviewResult>(`/people/${id}/import-as-expert`, body),

  /** 专家管理页直接对比并按项更新已有 expert_profiles */
  applyExpertProfile: (
    expertId: string,
    body: {
      profileContent: string;
      domainCode?: string;
      level?: 'senior' | 'domain';
      dryRun?: boolean;
      fieldChoices?: Record<string, 'old' | 'new'>;
    },
  ) => jpost<ExpertImportPreviewResult>(`/experts/${encodeURIComponent(expertId)}/apply-profile`, body),

  /**
   * 改名：旧 canonical_name 自动入 aliases[]，让 LLM 抽取里出现旧名仍能 dedup 到同一行。
   * 冲突响应：409 CANONICAL_NAME_CONFLICT（同 (canonical_name, org) 已被另一人占用）。
   */
  renamePerson: (id: string, body: { canonical_name?: string; role?: string; org?: string; description?: string }) =>
    jput<{
      id: string;
      canonical_name: string;
      aliases: string[];
      role: string | null;
      org: string | null;
      changed: boolean;
      previousName?: string;
    }>(`/people/${id}`, body),

  /** 删单个合并别名(不动本命)。 */
  removePersonAlias: (id: string, alias: string) =>
    jput<{ id: string; canonical_name: string; aliases: string[]; removedAlias: string }>(
      `/people/${id}`, { removeAlias: alias }),

  /** 硬删整条人物：事实表 SET NULL / DELETE，清 participantOverrides，删本行。不可撤销。 */
  deletePerson: (id: string) =>
    jdelete<{ ok: true; deleted: { id: string; canonical_name: string }; affected: Record<string, { action: string; n: number }> }>(
      `/people/${id}`),

  /**
   * 把指定 mn_axis_version 反写回 mn_*。仅对 source 为 llm_extracted/restored 的行覆盖；
   * manual_import / human_edit 的行保留不动。dryRun=true 只返回 affected 计数不真改。
   */
  restoreVersion: (versionId: string, body: { dryRun?: boolean } = {}) =>
    jpost<{
      fromVersion: { id: string; label: string; axis: string; scopeKind: string; scopeId: string | null };
      dryRun: boolean;
      affected: Record<string, Record<string, { deleted: number; inserted: number; skipped: number }>>;
      newRunId?: string;
      newVersionId?: string;
      newVersionLabel?: string;
    }>(`/versions/${versionId}/restore`, body),

  // Scopes
  listScopes: (q: { kind?: string; status?: string; dirty?: boolean } = {}) => {
    const params: Record<string, string> = {};
    if (q.kind) params.kind = q.kind;
    if (q.status) params.status = q.status;
    if (typeof q.dirty === 'boolean') params.dirty = String(q.dirty);
    const qs = new URLSearchParams(params).toString();
    return jget<{ items: any[] }>(`/scopes${qs ? '?' + qs : ''}`);
  },
  getScope: (id: string) => jget<any>(`/scopes/${id}`),
  createScope: (body: any) => jpost<any>('/scopes', body),
  updateScope: (id: string, body: { name?: string; status?: 'active' | 'archived'; description?: string; stewardPersonIds?: string[]; metadata?: Record<string, unknown> }) =>
    jput<any>(`/scopes/${id}`, body),
  deleteScope: (id: string) => jdelete<{ success: boolean }>(`/scopes/${id}`),
  bindMeeting: (scopeId: string, meetingId: string, reason?: string, expectedProjectId?: string) =>
    jpost<any>(`/scopes/${scopeId}/bindings`, { meetingId, reason, expectedProjectId }),
  listScopeMeetings: (scopeId: string) => jget<{
    meetingIds: string[];
    items?: Array<{
      id: string;
      title: string;
      meeting_kind: string | null;
      occurred_at: string | null;
      created_at: string;
      archived: boolean;
    }>;
  }>(`/scopes/${scopeId}/meetings`),

  // Crosslinks
  listCrossLinks: (axis: string, itemId: string, scopeId?: string) => {
    const qs = new URLSearchParams({ axis, itemId, ...(scopeId ? { scopeId } : {}) }).toString();
    return jget<{ items: any[] }>(`/crosslinks?${qs}`);
  },

  // Longitudinal
  getLongitudinal: (scopeId: string, kind: 'belief_drift' | 'decision_tree' | 'model_hit_rate') =>
    jget<any>(`/scopes/${scopeId}/longitudinal/${kind}`),

  createMeeting: (body: { title?: string; meetingKind?: string }) =>
    jpost<{ id: string; title: string; created_at: string }>('/meetings', body),
  /** 直接导入完整 ANALYSIS JSON，跳过 LLM 流水线。
   *  body 接受 { title?, meetingKind?, date?, participants?, analysis } 或顶层就是 AnalysisObject 形态。 */
  importMeetingJson: (body: Record<string, unknown>) =>
    jpost<{
      ok: boolean;
      id: string;
      title: string;
      created_at: string;
      imported: { tension: number; newCognition: number; focusMap: number; consensus: number; crossView: number; participants: number };
    }>('/meetings/import-json', body),
  updateMeeting: (id: string, body: { title: string }) =>
    jput<{ id: string; title: string; created_at: string; updated_at: string }>(`/meetings/${id}`, body),
  archiveMeeting: (id: string) =>
    jpost<{ id: string; title: string; archived: boolean }>(`/meetings/${id}/archive`),
  unarchiveMeeting: (id: string) =>
    jpost<{ id: string; title: string; archived: boolean }>(`/meetings/${id}/unarchive`),
  deleteMeeting: (id: string) =>
    jdelete<{ ok: boolean }>(`/meetings/${id}`),

  // Meeting shares (分享链接)
  createShare: (meetingId: string, body: { mode: 'link' | 'targeted'; targets?: string[]; expiresAt?: string }) =>
    jpost<{ id: string; share_token: string; mode: string; targets: string[]; created_at: string; expires_at: string | null }>(`/meetings/${meetingId}/shares`, body),
  listShares: (meetingId: string) =>
    jget<{ shares: Array<{ id: string; share_token: string; mode: string; targets: string[]; created_at: string; expires_at: string | null }> }>(`/meetings/${meetingId}/shares`),
  deleteShare: (meetingId: string, shareId: string) =>
    jdelete<{ ok: boolean }>(`/meetings/${meetingId}/shares/${shareId}`),
  getSharedMeeting: (token: string, view?: 'A' | 'B' | 'C') =>
    fetch(`/api/v1/meeting-notes/shared/${token}${view ? `?view=${view}` : ''}`)
      .then((r) => r.ok ? r.json() : Promise.reject(r)),
  /**
   * 把分享的会议 fork 到当前用户工作区(asset-only):
   * 复制 metadata + transcript;不复制 axis 数据,B 拿到副本后需在自己 ws 重跑引擎。
   * 同 share 在同 ws 二次导入返回原副本(alreadyImported=true)。
   * 错误:401 未登录 / 403 无 ws / 404 token 失效或源会议已删 / 410 链接过期
   */
  importSharedMeeting: (token: string) =>
    jpost<{
      meetingId: string;
      sourceMeetingId: string;
      sourceWorkspaceId: string;
      shareId: string;
      alreadyImported?: boolean;
    }>(`/shared/${token}/import`),
  unbindScope: (scopeId: string, meetingId: string) =>
    jdelete<{ success: boolean }>(`/scopes/${scopeId}/bindings/${meetingId}`),

  // Scope expert config（Phase 14 · 后端 #19 · 未上线时前端自动降级）
  getScopeConfig: (scopeId: string) => jget<{ scopeId: string; kind: string; preset: string; strategies: string[]; decorators: string[]; updatedAt?: string } | null>(`/scopes/${scopeId}/expert-config`),
  saveScopeConfig: (scopeId: string, body: { kind: string; preset: string; strategies?: string[]; decorators?: string[] }) =>
    jput<{ ok: boolean }>(`/scopes/${scopeId}/expert-config`, body),

  // Phase 15.1 · Speech metrics (#6 · 新路由 · 无破坏性)
  getSpeechMetrics: (meetingId: string) =>
    jget<{ items: Array<{ personId: string; personName?: string | null; personRole?: string | null; entropy: number; followedUp: number; qaRatio?: number; termDensity?: number }> } | null>(
      `/meetings/${meetingId}/speech-metrics`,
    ),

  // Phase 15.2 · Decision quality (#14 · 新路由 · 无破坏性)
  getDecisionQuality: (meetingId: string) =>
    jget<{ overall: number; dims: Array<{ id: string; label: string; score: number; note?: string }>; teamAvg?: number } | null>(
      `/meetings/${meetingId}/decision-quality`,
    ),

  // Phase 15.5 · Structured diff (可能破坏性 · 走 ?structured=1 开关)
  diffVersionsStructured: (a: string, b: string) =>
    jget<{ added: any[]; removed: any[]; changed: Array<{ path: string; before: unknown; after: unknown }> } | null>(
      `/versions/${a}/diff?vs=${b}&structured=1`,
    ),

  // Phase 15.11 · AxisMeta · Necessity audit
  getMeetingNecessityAudit: (meetingId: string) =>
    jget<{ meeting_id: string; verdict: string; suggested_duration_min?: number; reasons: Array<{ k: string; t: string; ratio?: number }>; computed_at: string } | null>(
      `/meetings/${meetingId}/necessity-audit`,
    ),

  // R4 · 人物轴 7th tab "盲区档案"：cognitive_biases + 自认矛盾派生
  getPersonBlindSpots: (personId: string) =>
    jget<{
      biases: Array<{
        id: string; bias_type: string; where_excerpt?: string; severity?: 'low' | 'med' | 'high';
        mitigated?: boolean; mitigation_strategy?: string; created_at: string; meeting_id?: string;
      }>;
      selfContradictions: Array<{
        id: string; topic_id: string; from: number; to: number; updated_at: string;
      }>;
    } | null>(
      `/people/${personId}/blind-spots`,
    ),

  // R4 · 项目轴 5th tab "责任盘点"：mn_commitments × ceo_attention_alloc 跨模块聚合
  getScopeResponsibility: (scopeId: string) =>
    jget<{
      items: Array<{
        personId: string; personName?: string;
        total: number; done: number; slipped: number; open: number;
        fulfillRate: number | null; attentionHours4w: number | null;
      }>;
      computedAt: string;
    } | null>(
      `/scopes/${encodeURIComponent(scopeId)}/responsibility`,
    ),

  // R3-A · 改动一：单场会议体征聚合（quality + necessity + affect + tension 四合一）
  getMeetingHealth: (meetingId: string) =>
    jget<{
      quality: { overall: number; dims: Array<{ id: string; label: string; score: number; note: string }>; computedAt?: string } | null;
      necessity: { verdict: 'async_ok' | 'partial' | 'needed'; suggestedDurationMin?: number; reasons?: Array<{ k?: string; t?: string }>; computedAt?: string } | null;
      affect: {
        samples?: Array<{ t?: number; v?: number; i?: number; tag?: string }>;
        tensionPeaks?: unknown;
        insightPoints?: unknown;
        peak?: { valence: number; intensity: number; tag?: string } | null;
        computedAt?: string;
      } | null;
      tension: { peakIntensity: number; count: number };
    } | null>(
      `/meetings/${meetingId}/health`,
    ),

  // Phase 15.12 · AxisPeople · Silence
  getMeetingSilence: (meetingId: string, q: { personId?: string } = {}) => {
    const qs = new URLSearchParams(q as any).toString();
    return jget<{ items: Array<{ id: string; person_id: string; person_name?: string; topic_id: string; state: 'spoke' | 'normal_silence' | 'abnormal_silence' | 'absent'; prior_topics_spoken: number; anomaly_score: number; computed_at: string }> }>(
      `/meetings/${meetingId}/silence${qs ? '?' + qs : ''}`,
    );
  },

  // Phase 15.13 · AxisKnowledge · Biases
  getMeetingBiases: (meetingId: string) =>
    jget<{ items: Array<{ id: string; bias_type: string; where_excerpt?: string; by_person_id?: string; by_person_name?: string; severity: 'low' | 'med' | 'high'; mitigated: boolean; mitigation_strategy?: string; created_at: string }> }>(
      `/meetings/${meetingId}/biases`,
    ),

  // Phase 15.14 · AxisMeta · Emotion curve
  getMeetingEmotionCurve: (meetingId: string) =>
    jget<{ meeting_id: string; samples: Array<{ t_sec: number; valence: number; intensity: number; tag?: string }>; tension_peaks: unknown[]; insight_points: unknown[]; computed_at: string } | null>(
      `/meetings/${meetingId}/emotion-curve`,
    ),

  // Phase 15.10 · AxisKnowledge · Judgments + Mental Models
  listScopeJudgments: (scopeId: string) =>
    jget<{ items: Array<{ id: string; text: string; abstracted_from_meeting_id: string; author_person_id?: string; author_name?: string; domain?: string; generality_score: number; reuse_count: number; linked_meeting_ids: string[]; created_at: string }> }>(
      `/scopes/${scopeId}/judgments`,
    ),
  getScopeMentalModelHitRate: (scopeId: string) =>
    jget<{ items: Array<{ id: string; model_name: string; invocations: number; hits: number; hit_rate: number; trend_30d?: number; flag: string; computed_at: string }> }>(
      `/scopes/${scopeId}/mental-models/hit-rate`,
    ),

  // 质量v2 Phase 2 · 4 个 R3-A 子维度 list 方法（前后端补齐 PendingSubdimTab 占位）
  listScopeConsensusTracks: (scopeId: string) =>
    jget<{ items: Array<{ id: string; topic: string; meeting_id: string; consensus_score: number; divergence_persons: unknown; dominant_view: string; evidence_refs: unknown; created_at: string }> }>(
      `/scopes/${scopeId}/consensus-tracks`,
    ),
  listScopeConceptDrifts: (scopeId: string) =>
    jget<{ items: Array<{ id: string; term: string; definition_at_meeting: unknown; drift_severity: string; first_observed_at: string; last_observed_at: string; updated_at: string }> }>(
      `/scopes/${scopeId}/concept-drifts`,
    ),
  listScopeTopicLineage: (scopeId: string) =>
    jget<{ items: Array<{ id: string; topic: string; birth_meeting_id: string; health_state: string; last_active_at: string; lineage_chain: unknown; mention_count: number; updated_at: string }> }>(
      `/scopes/${scopeId}/topic-lineage`,
    ),
  listScopeExternalExperts: (scopeId: string) =>
    jget<{ items: Array<{ id: string; name: string; domain: string; cited_in_meetings: Array<{ meeting_id: string; by_person_id?: string; citation_text?: string }>; cite_count: number; accuracy_score: number; expert_source_url?: string; updated_at: string }> }>(
      `/scopes/${scopeId}/external-experts`,
    ),

  // Phase 15.9 · AxisPeople Commitments
  listScopeCommitments: (scopeId: string, q: { personId?: string; state?: string } = {}) => {
    const qs = new URLSearchParams(q as any).toString();
    return jget<{ items: Array<{ id: string; meeting_id: string; person_id: string | null; person_name?: string | null; text: string; due_at?: string | null; state: string; progress: number; progress_ratio?: number; created_at: string }> }>(
      `/scopes/${scopeId}/commitments${qs ? '?' + qs : ''}`,
    );
  },

  // Phase 15.8 · AxisProjects 数据源（全新路由族 · 无破坏性）
  listScopeDecisions: (scopeId: string) =>
    jget<{ items: Array<{ id: string; meeting_id: string; title: string; proposer_person_id?: string; proposer_name?: string; based_on_ids: string[]; superseded_by_id?: string; confidence: number; is_current: boolean; rationale?: string; created_at: string; meeting_title?: string; meeting_at?: string }> }>(
      `/scopes/${scopeId}/decisions`,
    ),
  listScopeAssumptions: (scopeId: string) =>
    jget<{ items: Array<{ id: string; meeting_id: string; text: string; evidence_grade: string; verification_state: string; verifier_person_id?: string; verifier_name?: string; due_at?: string; underpins_decision_ids: string[]; confidence: number; created_at: string }> }>(
      `/scopes/${scopeId}/assumptions`,
    ),
  listScopeOpenQuestions: (scopeId: string, q: { status?: string; category?: string } = {}) => {
    const qs = new URLSearchParams(q as any).toString();
    return jget<{ items: Array<{ id: string; text: string; category: string; status: string; times_raised: number; first_raised_meeting_id?: string; last_raised_meeting_id?: string; owner_person_id?: string; owner_name?: string; due_at?: string; created_at: string }> }>(
      `/scopes/${scopeId}/open-questions${qs ? '?' + qs : ''}`,
    );
  },
  listScopeRisks: (scopeId: string) =>
    jget<{ items: Array<{ id: string; text: string; severity: string; mention_count: number; heat_score: number; trend: string; action_taken: boolean; created_at: string }> }>(
      `/scopes/${scopeId}/risks`,
    ),
  getScopeProvenance: (scopeId: string, decisionId: string, depth?: number) => {
    const qs = new URLSearchParams({ decisionId, ...(depth ? { depth: String(depth) } : {}) }).toString();
    return jget<{ decisionId: string; chain: Array<{ id: string; title: string; meeting_id: string; based_on_ids: string[]; proposer_person_id?: string; confidence: number; created_at: string; depth: number }> }>(
      `/scopes/${scopeId}/provenance?${qs}`,
    );
  },

  // Phase 15.7 · Schedule CRUD (#20 · 全新路由族)
  listSchedules: (q: { scopeId?: string; scopeKind?: string; axis?: string } = {}) => {
    const qs = new URLSearchParams(q as any).toString();
    return jget<{ items: Array<{ id: string; name: string; cron?: string; target?: string; next?: string; on: boolean; scopeKind?: string; axis?: string; preset?: string }> }>(
      `/schedules${qs ? '?' + qs : ''}`,
    );
  },
  createSchedule: (body: { name: string; cron?: string; scopeKind?: string; scopeId?: string; axis?: string; preset?: string; on?: boolean }) =>
    jpost<{ id: string; ok: boolean }>('/schedules', body),
  updateSchedule: (id: string, body: Partial<{ name: string; cron: string; scopeKind: string; scopeId: string; axis: string; preset: string; on: boolean }>) =>
    jput<{ ok: boolean }>(`/schedules/${id}`, body),
  deleteSchedule: (id: string) =>
    jdelete<{ ok: boolean }>(`/schedules/${id}`),

  // Phase 15.15 · C.1 · Tension classification
  getMeetingTensions: (id: string) =>
    jget<{ items: Array<{ id: string; tension_key: string; between_ids: string[]; display_between?: string[]; between_names?: string[]; topic: string; intensity: number; summary: string; moments: Array<{ who: string; text: string }>; display_moments?: Array<{ who: string; quote: string; turn?: number; reported?: boolean }>; source_review?: TensionSourceReview }> }>(`/meetings/${id}/tensions`),

  // P6.17「核 · 原文」：逐字原文，turn 与议题 #T 锚点同号
  getMeetingTranscript: (id: string) =>
    jget<{ turns: Array<{ turn: number; speaker: string | null; text: string }> }>(`/meetings/${id}/transcript`),

  // P6.18「问」：候选回答者（本场参会人 / 花名册 / 专家库）
  getAskRespondents: (id: string) =>
    jget<{
      participants: Array<{ id: string; name: string; role: string | null; rawLabel: string | null; confirmedPersonId: string | null; turnCount: number }>;
      roster: Array<{ id: string; name: string; role: string | null; org: string | null }>;
      experts: Array<{ id: string; name: string; title: string | null; domains: string[]; recommended: boolean }>;
      turnCount: number;
    }>(`/meetings/${id}/ask/respondents`),

  // 会议级 person-id(UUID) → 姓名 解析 map（张力/共识/分歧里出现的人物），供 P() 补种；悬空 id 不在 map 里
  getMeetingPersonNames: (id: string) =>
    jget<{ map: Record<string, string> }>(`/meetings/${id}/person-names`),

  // Sources (ingest)
  listSources: () => jget<{ items: any[] }>('/sources'),
  createSource: (body: {
    name: string;
    kind: 'lark' | 'zoom' | 'teams' | 'upload' | 'folder' | 'manual';
    config?: Record<string, unknown>;
    isActive?: boolean;
    scheduleCron?: string | null;
    createdBy?: string;
  }) => jpost<any>('/sources', body),
  getSourceHistory: (q: { sourceId?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams(
      Object.entries(q).reduce((acc: Record<string, string>, [k, v]) => {
        if (v !== undefined && v !== null && String(v) !== '') acc[k] = String(v);
        return acc;
      }, {}),
    ).toString();
    return jget<{ items: any[] }>(`/sources/history${qs ? `?${qs}` : ''}`);
  },
  triggerSourceImport: (id: string, triggeredBy?: string) =>
    jpost<any>('/sources/import', { id, triggeredBy }),
  uploadToSource: async (
    sourceId: string,
    file: File,
    opts?: {
      /** 'auto' = 服务端策略决定（重要会议 → claude-cli，其余 → staged） */
      mode?: MeetingRunMode | 'auto';
      preset?: 'lite' | 'standard' | 'max';
      /** 手动标记重要会议（仅 mode=auto 时影响选择）；不传 = 服务端自动识别 */
      important?: boolean;
    },
  ) => {
    const fd = new FormData();
    fd.append('file', file);
    if (opts?.mode) fd.append('mode', opts.mode);
    if (opts?.preset) fd.append('preset', opts.preset);
    if (opts?.important !== undefined) fd.append('important', String(opts.important));
    const r = await fetch(`${API_BASE}/sources/${sourceId}/upload`, {
      method: 'POST',
      headers: { 'X-API-Key': (import.meta as any).env?.VITE_API_KEY || 'dev-api-key' },
      credentials: 'include',
      body: fd,
    });
    if (!r.ok) throw new Error(`upload → ${r.status}`);
    return r.json();
  },

  // ===== P4b 复核 =====
  listMergeCandidates: (q: { status?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams(
      Object.entries(q).reduce((acc: Record<string, string>, [k, v]) => {
        if (v !== undefined && v !== null && String(v) !== '') acc[k] = String(v);
        return acc;
      }, {}),
    ).toString();
    return jget<{ items: MergeCandidate[] }>(`/entity-merge-candidates${qs ? '?' + qs : ''}`);
  },
  approveMergeCandidate: (id: string) =>
    jpost<{ ok: boolean; entityType: string; affected: any[] }>(`/entity-merge-candidates/${id}/approve`),
  rejectMergeCandidate: (id: string) =>
    jpost<{ ok: boolean }>(`/entity-merge-candidates/${id}/reject`),
  listUnresolvedMentions: (q: { status?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams(
      Object.entries(q).reduce((acc: Record<string, string>, [k, v]) => {
        if (v !== undefined && v !== null && String(v) !== '') acc[k] = String(v);
        return acc;
      }, {}),
    ).toString();
    return jget<{ items: UnresolvedMention[] }>(`/unresolved-mentions${qs ? '?' + qs : ''}`);
  },
  resolveUnresolvedMention: (id: string) =>
    jpost<{ ok: boolean }>(`/unresolved-mentions/${id}/resolve`),
  bindUnresolvedMention: (id: string, personId: string) =>
    jpost<BindMentionResult>(`/unresolved-mentions/${id}/bind`, { personId }),
  createPersonFromMention: (id: string, canonicalName?: string) =>
    jpost<BindMentionResult>(`/unresolved-mentions/${id}/create`, { canonicalName }),
  ignoreUnresolvedMention: (id: string, reason?: string) =>
    jpost<{ ok: boolean; alsoResolved: number }>(`/unresolved-mentions/${id}/ignore`, { reason }),
  rejectMentionCandidate: (id: string, personId: string) =>
    jpost<{ ok: boolean }>(`/unresolved-mentions/${id}/reject-candidate`, { personId }),

  // ===== 人物去重候选 / 合并日志 =====
  scanPeopleDuplicates: (workspaceId?: string) =>
    jpost<{ total: number; auto: number }>(`/people-merge-candidates/scan`, { workspaceId }),
  listPeopleMergeCandidates: (q: { status?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams(
      Object.entries(q).reduce((acc: Record<string, string>, [k, v]) => {
        if (v !== undefined && v !== null && String(v) !== '') acc[k] = String(v);
        return acc;
      }, {}),
    ).toString();
    return jget<{ items: PeopleMergeCandidate[] }>(`/people-merge-candidates${qs ? '?' + qs : ''}`);
  },
  approvePeopleMergeCandidate: (id: string, targetId?: string) =>
    jpost<{ ok: boolean; logId: string; targetId: string; sourceId: string }>(`/people-merge-candidates/${id}/approve`, { targetId }),
  rejectPeopleMergeCandidate: (id: string, reason?: string) =>
    jpost<{ ok: boolean }>(`/people-merge-candidates/${id}/reject`, { reason }),
  listPeopleMergeLog: (limit = 50) =>
    jget<{ items: PeopleMergeLogRow[] }>(`/people-merge-log?limit=${limit}`),
  undoPeopleMerge: (logId: string) =>
    jpost<{ ok: boolean; restoredRefs: number }>(`/people-merge-log/${logId}/undo`),

  // ===== 人物花名册（全局 mn_people）=====
  listPeopleRoster: (q: { q?: string; limit?: number; offset?: number; kind?: string; includeJunk?: boolean } = {}) => {
    const qs = new URLSearchParams(
      Object.entries(q).reduce((acc: Record<string, string>, [k, v]) => {
        if (v !== undefined && v !== null && String(v) !== '' && v !== false) acc[k] = String(v);
        return acc;
      }, {}),
    ).toString();
    return jget<{ items: PersonRosterRow[]; total: number }>(`/people${qs ? '?' + qs : ''}`);
  },
  getPersonMeetings: (id: string) =>
    jget<{ meetings: PersonMeeting[]; roleLabels: string[] }>(`/people/${encodeURIComponent(id)}/meetings`),
  adviseSpeaker: (meetingId: string, participantId: string, sourceVersion: string) =>
    jpost<SpeakerAdviceResponse>(`/meetings/${encodeURIComponent(meetingId)}/participants/advice`,
      { participantId, sourceVersion, confirmed: true }),
  getParticipantsReview: (meetingId: string) =>
    jget<{ items: ParticipantReview[] }>(`/meetings/${encodeURIComponent(meetingId)}/participants-review`),
  bindParticipant: (meetingId: string, body: { participantId: string; targetPersonId: string; attendanceOnly?: boolean; learnAlias?: boolean; sourceVersion?: string }) =>
    jpost<{
      ok: boolean;
      participantId: string;
      target: { id: string; canonicalName: string };
      reassigned: Array<{ table: string; reassigned: number; dropped: number }>;
      affectedTensionCount: number;
    }>(`/meetings/${encodeURIComponent(meetingId)}/participants/bind`, body),
  createPerson: (body: { canonicalName: string; meetingId?: string; role?: string; org?: string }) =>
    jpost<{ ok: boolean; person: { id: string; canonical_name: string; aliases: string[] } }>('/people', body),
};

export interface SpeakerClue {
  name: string;
  kind: 'attendance' | 'handoff' | 'dialogue';
  related?: { name: string; meetingId: string; title: string; line: number; text: string; term: string };
  reason?: string;
  quotes: { line: number; text: string; target: boolean }[];
}

export interface SpeakerAdviceResponse {
  rounds?: {profile: string; historyCount: number; review: string; counterexamples: {line:number; text:string}[]};
  items: SpeakerSuggestion[];
  leads?: SpeakerLead[];
  modelCalled: boolean;
  assessment?: string;
  outcome?: 'suggested' | 'filtered' | 'insufficient';
  examples?: {line: number; text: string}[];
}

export interface SpeakerSuggestion {
  tier?: 'high' | 'medium';
  verify?: string;
  person: { id: string; canonicalName: string };
  reason: string;
  caveat: string;
  quotes: { title: string; line: number; text: string; speaker?: string; target?: boolean; confirmedName?: string }[];
}

export type SpeakerLead = Omit<SpeakerSuggestion, 'person' | 'tier' | 'verify'> & {
  tier?: 'low';
  name?: string | null;
  role?: string | null;
};

export interface ParticipantReviewCandidate {
  attendanceOnly?: boolean;
  attendanceRecorded?: boolean;
  sources?: import('../apps/meeting/v1Api').EvidenceCitation[];
  person: {
    id: string;
    canonicalName: string;
    aliases: string[];
    role: string | null;
    org: string | null;
    personKind: string | null;
  };
  score: number;
  reasons: string[];
}

export interface ParticipantReview {
  companions?: { name: string; time?: string; line: number; text: string }[];
  sourceObservation?: boolean;
  canLearnAlias?: boolean;
  sourceVersion?: string;
  participantId: string;
  clues?: SpeakerClue[];
  rawLabel: string;
  normalizedLabel: string;
  labelKind: 'generic_asr' | 'named' | 'unknown';
  role: string | null;
  occurrences: number;
  status: 'pending' | 'confirmed' | 'rejected';
  confirmedPerson: {
    id: string;
    canonicalName: string;
    role: string | null;
    org: string | null;
    personKind: string | null;
  } | null;
  candidates: ParticipantReviewCandidate[];
  needsReview: boolean;
}

export interface PersonRosterRow {
  identity?: SubjectIdentity;
  id: string;
  canonicalName: string;
  aliases: string[];
  role: string | null;
  org: string | null;
  description: string | null;
  contentEntityId: string | null;
  bridged: boolean;
  personKind: string | null;
  workspaceId: string | null;
  createdAt: string;
}

export interface PersonMeeting {
  id: string;
  title: string;
  date: string | null;
}

export { API_BASE as MEETING_NOTES_API_BASE };

// ── SSE streaming ────────────────────────────────────────────────────────────

export interface StreamProgressEvent {
  tokensSoFar: number;
  ratio: number;
  message: string;
  snippet: string;
}
export interface StreamTerminalEvent {
  state: 'succeeded' | 'failed' | 'cancelled';
}

/**
 * 连接 GET /runs/:id/stream SSE 端点，实时接收生成进度。
 * 返回一个 cleanup 函数，调用后断开连接。
 */
export function streamRunProgress(
  runId: string,
  handlers: {
    onProgress?: (data: StreamProgressEvent) => void;
    onTerminal?: (data: StreamTerminalEvent) => void;
    onError?: (err: Error) => void;
  },
): () => void {
  const ctrl = new AbortController();

  (async () => {
    try {
      const response = await fetch(`${API_BASE}/runs/${runId}/stream`, {
        headers: authHeader(),
        signal: ctrl.signal,
      });
      if (!response.ok || !response.body) return;

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });

        // SSE blocks are separated by double newline
        const blocks = buf.split('\n\n');
        buf = blocks.pop() ?? '';

        for (const block of blocks) {
          let event = 'message';
          let data = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event: ')) event = line.slice(7).trim();
            if (line.startsWith('data: ')) data = line.slice(6).trim();
          }
          if (!data) continue;
          try {
            const parsed = JSON.parse(data);
            if (event === 'progress') handlers.onProgress?.(parsed as StreamProgressEvent);
            if (event === 'terminal') handlers.onTerminal?.(parsed as StreamTerminalEvent);
          } catch { /* malformed chunk */ }
        }
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') handlers.onError?.(e instanceof Error ? e : new Error(String(e)));
    }
  })();

  return () => ctrl.abort();
}
