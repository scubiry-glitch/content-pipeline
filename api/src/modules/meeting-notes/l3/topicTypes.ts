// api/src/modules/meeting-notes/l3/topicTypes.ts
// 议题优先视图数据结构定义（ADR-006 P2.2 / PRD-014 M1）

import type { ViewMeta, ViewMetaRowLike } from '../../../kernel/contracts/index.js';

export interface RawDecisionRow extends ViewMetaRowLike {
  source_quote?: string | null;
  id: string;
  meeting_id?: string | null;
  title: string;
  rationale?: string | null;
  proposer_person_id?: string | null;
  proposer_name?: string | null;
  is_current?: boolean;
  needs_review?: boolean;
  review_reason?: string | null;
  weakest_assumption_grade?: string | null;
  anchor_turns?: number[] | null;
}

export interface RawCommitmentRow extends ViewMetaRowLike {
  evidence_refs?: unknown;
  id: string;
  meeting_id?: string | null;
  person_id?: string | null;
  owner_name?: string | null;
  raw_name?: string | null;
  text: string;
  state: string;
  progress?: number | null;
  due_at?: string | Date | null;
  overdue_days?: number | null;
  unowned?: boolean;
  anchor_turns?: number[] | null;
}

export interface RawAssumptionRow extends ViewMetaRowLike {
  source_quote?: string | null;
  id: string;
  meeting_id?: string | null;
  text: string;
  grade?: string | null;
  state?: string | null;
  affected_decisions?: string[] | null;
  anchor_turns?: number[] | null;
}

export interface RawQuestionRow extends ViewMetaRowLike {
  source_quote?: string | null;
  id: string;
  first_meeting?: string | null;
  last_meeting?: string | null;
  anchor_run_meeting?: string | null;
  text: string;
  status: string;
  times_raised?: number | null;
  owner_person_id?: string | null;
  owner_name?: string | null;
  anchor_turns?: number[] | null;
}

export interface RawRiskRow extends ViewMetaRowLike {
  source_quote?: string | null;
  id: string;
  first_meeting?: string | null;
  text: string;
  severity?: string | null;
  heat?: number | null;
  trend?: string | null;
  has_action?: boolean;
  anchor_turns?: number[] | null;
}

export interface RawJudgmentRow extends ViewMetaRowLike {
  id: string;
  source_quote?: string | null;
  abstracted_from_meeting_id?: string | null;
  author_person_id?: string | null;
  author_name?: string | null;
  text: string;
  domain?: string | null;
  anchor_turns?: number[] | null;
}

export interface RawTensionRow {
  id: string;
  meeting_id?: string | null;
  topic?: string | null;
  summary?: string | null;
  intensity?: number | null;
  between_ids?: string[] | null;
  between_names?: Array<string | null> | null;
  moments?: unknown;
  stage_run?: string | null;
  anchor_turns?: number[];
  reviewedDisagreement?: boolean;
  source?: string | null;
  updated_at?: string | Date | null;
}

export interface RawCounterfactualRow {
  id: string;
  source?: string | null;
  updated_at?: string | Date | null;
  meeting_id?: string | null;
  rejected_path: string;
  rejected_at_decision_id?: string | null;
  rejected_by_person_id?: string | null;
  rejected_by_name?: string | null;
  anchor_turns?: number[] | null;
}

export interface RawRelationRow {
  id: string;
  src_type: string;
  src_id: string;
  dst_type: string;
  dst_id: string;
  rel: string;
  status: string;
  entity_name?: string | null;
}

export interface TopicSourceExcerpt {
  node: string;
  turn: number;
  quote: string;
}

export interface TopicAssemblyInput {
  sourceEvidenceByNode?: ReadonlyMap<string, TopicSourceExcerpt[]>;
  targetKind: 'meeting' | 'scope';
  targetId: string;
  title: string | null;
  quoteHitRate?: number | null;
  forceDegraded?: boolean;
  decisions: RawDecisionRow[];
  commitments: RawCommitmentRow[];
  assumptions: RawAssumptionRow[];
  questions: RawQuestionRow[];
  risks: RawRiskRow[];
  judgments: RawJudgmentRow[];
  tensions: RawTensionRow[];
  counterfactuals: RawCounterfactualRow[];
  relations: RawRelationRow[];
}

export interface TopicBrief {
  sourceEvidence?: TopicSourceExcerpt[];
  id: string;
  title: string;
  summary: string;
  tags: string[];
  hasTension: boolean;
  needsReview: boolean;
  hasChronicQuestion: boolean;
  backgroundFacts: Array<{
    id: string;
    text: string;
    kind: 'assumption' | 'fact';
    grade: string | null;
    state: string | null;
    anchors: number[];
  }>;
  decisions: Array<{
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
    commitments: Array<{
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
    }>;
  }>;
  stances: Array<{
    personId: string | null;
    name: string;
    stance: 'support' | 'oppose' | 'reserved' | 'mixed' | 'stated' | 'follow_up' | 'alternative';
    positions: Array<{ id: string; text: string; reported: boolean; anchors: number[] }>;
    claims: Array<{ id: string; text: string; kind: 'decision' | 'judgment'; anchors: number[] }>;
    concerns: Array<{ id: string; text: string; kind: 'tension' | 'counterfactual' | 'risk'; anchors: number[] }>;
    rejectedAlternatives?: Array<{ id: string; text: string; anchors: number[] }>;
    openQuestions: Array<{ id: string; text: string; status: string; anchors: number[] }>;
    progress: Array<{ id: string; text: string; state: string; progress: number | null; unowned: boolean }>;
  }>;
  openQuestions: Array<{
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
  }>;
  risks: Array<{
    id: string;
    text: string;
    severity: string | null;
    heat: number | null;
    trend: string | null;
    hasAction: boolean;
    proposedRelationCount: number;
    anchors: number[];
  }>;
  anchors: number[];
  proposedRelationCount: number;
  unownedCount: number;
  meta: ViewMeta;
}

export interface TopicBriefsResult {
  sourceExcerpts?: Record<number, string>;
  sourceTurnPreviews?: Record<number, string>;
  alternativeSourceTurns?: Record<number, string>;
  /** False when at least one meeting-view query failed. */
  aggregationComplete?: boolean;
  targetKind: 'meeting' | 'scope';
  targetId: string;
  title: string | null;
  topics: TopicBrief[];
  pendingProposedCount: number;
  pendingUnownedCount: number;
  meta: ViewMeta;
}
