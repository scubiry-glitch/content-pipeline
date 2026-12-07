// api/src/modules/ceo/planning/types.ts
// 每日焦点 & 每周复盘生成器类型契约（ADR-006 P3.1 / P3.2）

import type { ViewMeta, ViewMetaRowLike } from '../../../kernel/contracts/index.js';

export type ConfidentialityLevel = 'public' | 'internal' | 'secret';

export interface PlanningCommitmentRow extends ViewMetaRowLike {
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
}

export interface PlanningDecisionRow extends ViewMetaRowLike {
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

export interface PlanningAssumptionRow extends ViewMetaRowLike {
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
}

export interface PlanningDependencyRef {
  type: 'mn.commitment' | 'mn.decision' | 'mn.assumption';
  id: string;
  label: string;
  meetingId: string | null;
  personId: string | null;
  confidentiality: ConfidentialityLevel;
}

export interface DailyFocusItem {
  id: string;
  rank: number;
  priority: 'P0' | 'P1' | 'P2';
  category:
    | 'overdue_commitment'
    | 'falsified_assumption'
    | 'decision_review'
    | 'due_soon_commitment'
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

export interface PlanningBundle {
  axis: 'planning-daily-weekly';
  generatedAt: string;
  cached: boolean;
  memberHash: string;
  dirty: boolean;
  basisChanged: boolean;
  basisChangedIds: string[];
  highestConfidentiality: ConfidentialityLevel;
  dailyFocus: DailyFocusItem[];
  weeklyReview: WeeklyReviewDraft;
  dependsOnIds: string[];
  meta: ViewMeta;
}
