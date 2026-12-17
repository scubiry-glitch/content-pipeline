// webapp/src/apps/ceo/planning/planningApi.ts
// App 3 CEO 规划台 /api/v1 客户端（ADR-006 P3.1–P3.4）

import { API_KEY, BASE_URL } from '../../../api/client';
import type { ViewMeta } from '../../../shared/viewMeta';

export type ConfidentialityLevel = 'public' | 'internal' | 'secret';

export interface PlanningDependencyRef {
  type: 'mn.commitment' | 'mn.decision' | 'mn.assumption';
  id: string;
  label: string;
  meetingId: string | null;
  personId: string | null;
  confidentiality: ConfidentialityLevel;
}

export interface AgendaItem {
  sourceKey: string;
  title: string;
  state: 'planned' | 'delegated' | 'done';
  weekStart: string;
  revision?: string;
  nextStep?: string | null;
  currentBasisVersion?: string;
  owner: string | null;
  reviewOn: string | null;
  basisVersion: string;
  confidentiality: ConfidentialityLevel;
  scopeId: string | null;
}

export interface DailyFocusItem {
  id: string;
  rank: number;
  sourceKey: string;
  basisVersion: string;
  evidenceDay: string | null;
  priority: 'P0' | 'P1' | 'P2';
  category:
    | 'overdue_commitment'
    | 'falsified_assumption'
    | 'decision_review'
    | 'due_soon_commitment'
    | 'at_risk_commitment'
    | 'recent_commitment'
    | 'follow_up'
    | 'attention_gap';
  title: string;
  rationale: string;
  actionHint: string;
  confidentiality: ConfidentialityLevel;
  dependsOnIds: string[];
  dependencies: PlanningDependencyRef[];
  basisChanged: boolean;
  basisNotice: string | null;
}

export interface WeeklyReviewDraft {
  weekStart: string;
  weekEnd: string;
  headline: string;
  commitmentScorecard: {
    total: number;
    done: number;
    onTrack: number;
    atRisk: number;
    slipped: number;
    cancelled: number;
  };
  decisionChanges: Array<{
    id: string;
    title: string;
    status: 'superseded' | 'needs_review';
    reason: string | null;
    meetingId: string | null;
    confidentiality: ConfidentialityLevel;
  }>;
  falsifiedAssumptions: Array<{
    id: string;
    text: string;
    affectedDecisionCount: number;
    meetingId: string | null;
    confidentiality: ConfidentialityLevel;
  }>;
  attentionSummary: Array<{
    projectId: string | null;
    projectName: string;
    hours: number;
    sharePct: number;
  }>;
  nextWeekFocus: string[];
  markdown: string;
  confidentiality: ConfidentialityLevel;
  dependsOnIds: string[];
  basisChanged: boolean;
  basisNotice: string | null;
}

export interface DailyFocusReport {
  schemaVersion:'ceo.daily_focus.v2'; memberHash:string; headline:string; actions:string[];
  confidence:'high'|'medium'|'low'; method:'model'|'rule'|'fallback';
  items:{id:string;brief:string;action:string;confidence:'high'|'medium'|'low';method:'model'|'rule'|'fallback'}[];
}
export type DailyPushSettings = {canEdit:boolean;destinations:string[];overrideRef:string|null;defaultRef:string|null;
  effective:{ref:string;source:'environment'|'override'|'default'}|null};
export interface PlanningBundle {
  focusReport?: DailyFocusReport;
  axis: 'planning-daily-weekly';
  generatedAt: string;
  cached: boolean;
  memberHash: string;
  dirty: boolean;
  basisChanged: boolean;
  basisChangedIds: string[];
  highestConfidentiality: ConfidentialityLevel;
  agenda: AgendaItem[];
  dailyFocus: DailyFocusItem[];
  weeklyReview: WeeklyReviewDraft;
  dependsOnIds: string[];
  meta: ViewMeta;
}

export interface EgressGateInfo {
  payloadHash:string;
  allowed: boolean;
  decision: 'allowed' | 'blocked' | 'confirmed_allowed';
  highestConfidentiality: ConfidentialityLevel;
  requiresHumanConfirmation: boolean;
  secretItemIds: string[];
  auditId: string | null;
  reason: string;
}

export interface EgressAuditRow {
  id: string;
  channel: string;
  destination: string | null;
  highestConfidentiality: ConfidentialityLevel;
  decision: 'allowed' | 'blocked' | 'confirmed_allowed';
  humanConfirmed: boolean;
  confirmedBy: string | null;
  reason: string | null;
  createdAt: string;
}

function buildHeaders(hasBody: boolean): Record<string, string> {
  const h: Record<string, string> = {};
  if (hasBody) h['Content-Type'] = 'application/json';
  try {
    const bearer = typeof localStorage !== 'undefined' ? localStorage.getItem('cp_bearer_token') : null;
    if (bearer) h.Authorization = `Bearer ${bearer}`;
    else if (API_KEY) h['X-API-Key'] = API_KEY;
  } catch {
    if (API_KEY) h['X-API-Key'] = API_KEY;
  }
  return h;
}

async function callV1<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, body?: unknown, signal?: AbortSignal): Promise<{ status: number; data: T }> {
  const hasBody = body !== undefined;
  const res = await fetch(`${BASE_URL.replace(/\/$/, '')}${path}`, {
    method,
    signal,
    credentials: 'include',
    headers: buildHeaders(hasBody),
    body: hasBody ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !(res.status === 403 && (data as any).code === 'EGRESS_SECRET_CONFIRMATION_REQUIRED')) {
    throw new Error((data as any)?.message || (data as any)?.error || `HTTP ${res.status}`);
  }
  return { status: res.status, data: data as T };
}

export type CommitmentManualStatus = 'done' | 'cancelled' | 'on_track' | 'slipped';

export interface TriageCommitment {
  id: string;
  text: string;
  ownerName: string | null;
  dueAt: string | null;
  state: string;
  meetingId: string | null;
  overdueDays: number | null;
  createdAt: string | null;
}

export interface CommitmentTriage {
  counts: { overdue: number; noDue: number; unowned: number; openTotal: number; closed7d: number };
  overdue: TriageCommitment[];
  noDue: TriageCommitment[];
}

export interface CeoGoalBoardItem {
  reference?: { lineId: string; version: string; ledgerIds: string[] };
  lineKey: string;
  label: string;
  domainName: string | null;
  subjectNames: string[];
  goal: string | null;
  goalConfirmed: boolean;
  status: string;
  flags: string[];
  signalScore5: number;
  signalTier: string;
  memberCount: number;
  contentQualified: boolean;
  riskAlerts: string[];
}

export interface CeoGoalBoardAggregate {
  goalBoard: CeoGoalBoardItem[];
  unresolvedTensions: Array<{
    id: string;
    lineKey: string | null;
    title: string;
    reason: string;
    severity: 'high' | 'medium';
    source: string;
    at: string | null;
  }>;
  pendingFactChecks: Array<{
    assetId: string;
    title: string;
    claim: string;
    status: string;
    lineKeys: string[];
    at: string | null;
  }>;
  summary: {
    totalLines: number;
    confirmedGoals: number;
    linesWithRisks: number;
    unresolvedTensionCount: number;
    pendingFactCheckCount: number;
  };
  meta: ViewMeta;
}

export interface DailyPushSettingsView {
  source: 'request_override' | 'workspace_setting' | 'env_default' | 'none';
  enabled: boolean;
  webhookMasked: string | null;
  hasWorkspaceWebhook: boolean;
  chatId: string | null;
  updatedAt: string | null;
}

export interface OkrKrConfigInput {
  id: string;
  objectiveId: string;
  objectiveTitle: string;
  title: string;
  owner?: string | null;
  anchorConceptIds: string[];
  anchorConceptNames?: string[];
  preferredLineKey?: string | null;
  minEvidenceCount?: number;
}

export interface OkrKrCoverageView {
  id: string;
  objectiveId: string;
  objectiveTitle: string;
  title: string;
  owner: string | null;
  anchorConcepts: Array<{ id: string; name: string }>;
  preferredLineKey: string | null;
  minEvidenceCount: number;
  coverageStatus: 'covered' | 'weak' | 'uncovered';
  needsEvidence: boolean;
  gapReason: string | null;
  totalMembers: number;
  qualifiedLines: number;
  maxSignalScore5: number;
  matchedLines: Array<{
    key: string;
    label: string;
    memberCount: number;
    signalScore5: number;
    signalTier: string;
    contentQualified: boolean;
    status: string;
    matchReason: 'preferred' | 'concept_anchor' | 'name_fallback';
  }>;
}

export interface CeoOkrCoverageView {
  objectives: Array<{
    objectiveId: string;
    objectiveTitle: string;
    totalKrs: number;
    coveredKrs: number;
    weakKrs: number;
    uncoveredKrs: number;
    coveragePct: number;
    krs: OkrKrCoverageView[];
  }>;
  needsEvidenceKrs: OkrKrCoverageView[];
  summary: {
    totalObjectives: number;
    totalKrs: number;
    coveredKrs: number;
    weakKrs: number;
    uncoveredKrs: number;
    coveragePct: number;
    needsEvidenceCount: number;
  };
  availableLines: Array<{ key: string; label: string }>;
  meta: ViewMeta;
}

export type GoalSection = 'goals' | 'tensions' | 'facts';
export interface OkrCoverageData {
  summary: { total:number; covered:number; partial:number; missing:number };
  objectives: { id:string; groupTitle:string; title:string; target:string; krs: {
    id:string; title:string; target:string; status:'covered'|'partial'|'missing';
    activeAnchors:number; linkCount:number; strongLinks:number;
    anchors: { id:string; label:string; state:string; links:{ key:string; label:string; memberCount:number; preferred:boolean }[] }[];
  }[] }[];
}
export interface GoalBoardData {
  summary: { lines: number; confirmed: number; highTensions: number; tensions: number; pendingFacts: number };
  offset: number; total: number; limit: number;
  goals: { key: string; label: string; subjects: string[]; dimensions: string[]; goal: string; confirmed: boolean;
    status: string; members: number; lastAt: string | null; highTensions: number; pendingFacts: number; riskAlerts: string[] }[];
  items: { text: string; status: string; intensity: string; evidence: string; dimensions: string[]; lineKeys: string[];
    node: { kind: 'document' | 'discussion'; id: string; title: string; at: string | null } }[];
}
export interface ReviewTopic {
  topicId: string;
  scopeId: string;
  scopeName: string;
  name: string;
  questions: { id: string; text: string; origin: 'rule' | 'model' }[];
  axes: { id: string; name: string; axis: 'people' | 'projects' | 'knowledge'; state: string }[];
}

function reviewQuery(workspaceId: string, scopeId: string | null) {
  const q = new URLSearchParams({ workspaceId });
  if (scopeId) q.set('scopeId', scopeId);
  return q;
}

export const ceoPlanningApi = {
  async getGoalBoard(scopeId?: string | null): Promise<CeoGoalBoardAggregate> {
    const qs = scopeId ? `?scopeId=${encodeURIComponent(scopeId)}` : '';
    return (await callV1<CeoGoalBoardAggregate>('GET', `/ceo/planning/goal-board${qs}`)).data;
  },
  async getOkrCoverage(scopeId?: string | null, signal?: AbortSignal): Promise<CeoOkrCoverageView> {
    const qs = scopeId ? `?scopeId=${encodeURIComponent(scopeId)}` : '';
    return (await callV1<CeoOkrCoverageView>('GET', `/ceo/okr/coverage${qs}`, undefined, signal)).data;
  },
  async saveOkrConfig(krs: OkrKrConfigInput[]) {
    return (await callV1<{ total: number; inserted: number; updated: number; unchanged: number; anchoredCount: number }>(
      'POST',
      '/ceo/okr/config',
      { krs },
    )).data;
  },
  async setOkrPreferredLine(krId: string, preferredLineKey: string | null) {
    return (await callV1<{ id: string; preferredLineKey: string | null }>(
      'PATCH',
      `/ceo/okr/krs/${encodeURIComponent(krId)}/preferred-line`,
      { preferredLineKey },
    )).data;
  },
  async getPushSettings(): Promise<DailyPushSettingsView> {
    return (await callV1<DailyPushSettingsView>('GET', '/ceo/planning/push/settings')).data;
  },
  async savePushSettings(input: { webhookUrl?: string | null; chatId?: string | null; enabled?: boolean }): Promise<DailyPushSettingsView> {
    return (await callV1<DailyPushSettingsView>('PUT', '/ceo/planning/push/settings', input)).data;
  },
  async pushNow(opts?: { scopeId?: string | null; dryRun?: boolean; humanConfirmed?: boolean; confirmationReason?: string }) {
    const { status, data } = await callV1<any>('POST', '/ceo/planning/push/now', opts ?? {});
    if (status === 403) {
      return { blocked: true as const, gate: data.gate as EgressGateInfo, message: String(data.message ?? '') };
    }
    return {
      blocked: false as const,
      mode: String(data.mode),
      delivered: Boolean(data.delivered),
      destinationSource: data.destinationSource as DailyPushSettingsView['source'],
    };
  },
  async getBoundPushSettings(ws:string,signal?:AbortSignal){
    return (await callV1<DailyPushSettings>('GET','/ceo/planning/push/settings?'+reviewQuery(ws,null),undefined,signal)).data;
  },
  async saveBoundPushSettings(ws:string,overrideRef:string|null,defaultRef:string|null){
    return (await callV1<DailyPushSettings>('PUT','/ceo/planning/push/settings?'+reviewQuery(ws,null),{overrideRef,defaultRef})).data;
  },
  async dailyFocus(workspaceId:string,scopeId:string|null) {
    return (await callV1<DailyFocusReport>('POST','/ceo/planning/daily-focus',{workspaceId,scopeId})).data;
  },
  async okrCoverage(ws: string, scope: string | null, signal: AbortSignal) {
    const path = '/knowledge/okr-coverage?' + reviewQuery(ws, scope);
    return (await callV1<{ data: OkrCoverageData; meta: ViewMeta }>('GET', path, undefined, signal)).data;
  },
  async goalBoard(ws: string, scope: string | null, section: GoalSection, dimension: string, allTensions: boolean, offset: number, signal: AbortSignal) {
    const q = reviewQuery(ws, scope);
    q.set('section', section);
    q.set('offset', String(offset));
    if (dimension) q.set('dimension', dimension);
    if (section === 'tensions' && allTensions) q.set('severity', 'all');
    return (await callV1<{ data: GoalBoardData; meta: ViewMeta }>('GET', '/knowledge/goal-board?' + q, undefined, signal)).data;
  },
  async reviewTopics(ws: string, scope: string | null) {
    const path = '/content-library/topic-candidates?' + reviewQuery(ws, scope);
    return (await callV1<{ available: boolean; items: ReviewTopic[] }>('GET', path)).data;
  },
  async decideTopic(ws: string, topic: ReviewTopic, id: string, state: 'confirmed' | 'rejected') {
    const path = '/content-library/topic-candidates/' + encodeURIComponent(topic.topicId) + '?' + reviewQuery(ws, topic.scopeId);
    return callV1('PATCH', path, { questionIds: [id], state });
  },
  async getCommitmentTriage(opts?: { scopeId?: string | null; limit?: number }): Promise<CommitmentTriage> {
    const q = new URLSearchParams();
    if (opts?.scopeId) q.set('scopeId', opts.scopeId);
    if (opts?.limit) q.set('limit', String(opts.limit));
    const qs = q.toString();
    return (await callV1<CommitmentTriage>('GET', '/ceo/planning/commitments/triage' + (qs ? '?' + qs : ''))).data;
  },

  /** 人工更新承诺状态（写 human 关系边，账本派生 state 随之刷新） */
  async setCommitmentStatus(id: string, input: { status: CommitmentManualStatus; newDue?: string; note?: string }) {
    return (await callV1<{ id: string; state: string; dueAt: string | null }>('PATCH', '/commitments/' + encodeURIComponent(id) + '/status', input)).data;
  },

  /** 批量清理陈年无死线 / 无具名真人承诺（写 human cancels 边） */
  async batchTriageCommitments(input: {
    mode: 'archive_stale_undated' | 'archive_placeholder_owners';
    olderThanDays?: number;
    scopeId?: string | null;
    limit?: number;
    dryRun?: boolean;
    candidateIds?: string[];
    note?: string;
  }) {
    return (await callV1<{
      mode: string;
      olderThanDays: number;
      dryRun: boolean;
      matched: number;
      updated: number;
      updatedIds: string[];
      candidateIds?: string[];
    }>('POST', '/commitments/batch-triage', input)).data;
  },

  async saveItem(key: string, input: {
    state: AgendaItem['state']; title?: string; owner?: string; reviewOn?: string; nextStep?: string;
    revision?: string; basisVersion?: string; scopeId?: string | null;
  }, expectedWorkspaceId?: string) {
    const query = expectedWorkspaceId ? '?' + new URLSearchParams({ expectedWorkspaceId }) : '';
    await callV1('PUT', '/ceo/planning/items/' + encodeURIComponent(key) + query, input);
  },

  async getPlanning(opts?: { scopeId?: string | null; refresh?: boolean; expectedWorkspaceId?: string }): Promise<PlanningBundle> {
    const q = new URLSearchParams();
    if (opts?.expectedWorkspaceId) q.set('expectedWorkspaceId', opts.expectedWorkspaceId);
    if (opts?.scopeId) q.set('scopeId', opts.scopeId);
    if (opts?.refresh) q.set('refresh', '1');
    const qs = q.toString();
    const { data } = await callV1<PlanningBundle>('GET', `/ceo/planning${qs ? `?${qs}` : ''}`);
    return data;
  },

  async exportMarkdown(opts?: { scopeId?: string | null; humanConfirmed?: boolean; confirmationReason?: string }) {
    const { status, data } = await callV1<any>('POST', '/ceo/planning/export', opts ?? {});
    if (status === 403) {
      return { blocked: true as const, gate: data.gate as EgressGateInfo, message: String(data.message ?? '') };
    }
    return { blocked: false as const, gate: data.gate as EgressGateInfo, filename: String(data.filename), markdown: String(data.markdown) };
  },

  async pushFeishu(opts?: {
    workspaceId?:string;
    destinationRef?:string;
    expectedRef?:string;
    confirmationHash?:string;
    useModelReport?:boolean;
    scopeId?: string | null;
    webhookUrl?: string | null;
    dryRun?: boolean;
    humanConfirmed?: boolean;
    confirmationReason?: string;
  }) {
    const { status, data } = await callV1<any>('POST', '/ceo/planning/push/feishu', opts ?? {});
    if (status === 403) {
      return { blocked: true as const, gate: data.gate as EgressGateInfo, message: String(data.message ?? '') };
    }
    return {
      blocked: false as const,
      gate: data.gate as EgressGateInfo,
      dryRun: Boolean(data.dryRun),
      delivered: Boolean(data.delivered),
      destination: String(data.destination ?? ''),
      card: data.card,
    };
  },

  async listEgressAudit(limit = 15): Promise<EgressAuditRow[]> {
    const { data } = await callV1<{ items: EgressAuditRow[] }>('GET', `/ceo/planning/egress-audit?limit=${limit}`);
    return data.items ?? [];
  },

  async updateConfidentiality(nodeType: string, id: string, confidentiality: ConfidentialityLevel) {
    const { data } = await callV1<{ ok: boolean }>('PATCH', '/ceo/planning/confidentiality', {
      nodeType,
      id,
      confidentiality,
    });
    return data;
  },
};
