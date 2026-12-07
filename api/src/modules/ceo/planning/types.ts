// api/src/modules/ceo/planning/types.ts
// 每日焦点 & 每周复盘生成器类型契约（ADR-006 P3.1 / P3.2）

import type { ViewMeta, ViewMetaRowLike } from '../../../kernel/contracts/index.js';

export type ConfidentialityLevel = 'public' | 'internal' | 'secret';

interface EvidenceRow extends ViewMetaRowLike {
  evidence_at?: string | Date | null;
  evidence_meeting_id?: string | null;
  evidence_id?: string | null;
}

export interface PlanningCommitmentRow extends EvidenceRow {
  id: string;
  text: string;
  owner_name?: string | null;
  person_id?: string | null;
  meeting_id?: string | null;
  state: string;
  progress?: number | null;
  due_at?: string | Date | null;
  overdue_days?: number | null;
  unowned?: boolean;
  confidentiality?: ConfidentialityLevel | null;
  planning_members?: PlanningCommitmentRow[];
}

export interface PlanningDecisionRow extends EvidenceRow {
  id: string;
  title: string;
  rationale?: string | null;
  meeting_id?: string | null;
  proposer_person_id?: string | null;
  proposer_name?: string | null;
  is_current?: boolean;
  needs_review?: boolean;
  review_reason?: string | null;
  confidentiality?: ConfidentialityLevel | null;
}

export interface PlanningAssumptionRow extends EvidenceRow {
  id: string;
  text: string;
  meeting_id?: string | null;
  grade?: string | null;
  state?: string | null;
  affected_decisions?: string[] | null;
  confidentiality?: ConfidentialityLevel | null;
}

export interface PlanningAttentionRow {
  project_id?: string | null;
  project_name?: string | null;
  week_start?: string | Date | null;
  hours: number;
  kind?: string | null;
}

export interface PlanningLedgerInput {
  nowIso: string;
  commitments: PlanningCommitmentRow[];
  decisions: PlanningDecisionRow[];
  assumptions: PlanningAssumptionRow[];
  attention: PlanningAttentionRow[];
  basisChangedIds?: string[];
  agenda?: AgendaItem[];
  priorCompletions?: Record<string, string>;
}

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
  egressItems: Array<{ id: string; confidentiality: ConfidentialityLevel }>;
  markdown: string;
  confidentiality: ConfidentialityLevel;
  dependsOnIds: string[];
  basisChanged: boolean;
  basisNotice: string | null;
}

export interface PlanningBundle {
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
