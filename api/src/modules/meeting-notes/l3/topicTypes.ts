// api/src/modules/meeting-notes/l3/topicTypes.ts
// 议题优先视图数据结构定义（ADR-006 P2.2 / PRD-014 M1）

import type { ViewMeta, ViewMetaRowLike } from '../../../kernel/contracts/index.js';

/** G6.2 · 纪要对账标记：origin='summary' 为纪要补充（不是会上发言）；summary_conflict 为纪要与逐字稿说法不一致 */
export interface SummaryMarkRow {
  origin?: string | null;
  summary_conflict?: { quote: string; note: string } | null;
}

/** 议题卡条目上的纪要标记（只在有值时出现） */
export interface SummaryMarkItem {
  fromSummary?: boolean;
  summaryConflict?: { quote: string; note: string };
}

export interface RawDecisionRow extends ViewMetaRowLike, SummaryMarkRow {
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

export interface RawCommitmentRow extends ViewMetaRowLike, SummaryMarkRow {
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

export interface RawAssumptionRow extends ViewMetaRowLike, SummaryMarkRow {
  source_quote?: string | null;
  id: string;
  meeting_id?: string | null;
  text: string;
  grade?: string | null;
  state?: string | null;
  affected_decisions?: string[] | null;
  anchor_turns?: number[] | null;
}

export interface RawQuestionRow extends ViewMetaRowLike, SummaryMarkRow {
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

export interface RawRiskRow extends ViewMetaRowLike, SummaryMarkRow {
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

/** G6.1 · 事实（Stage 1 claims） */
export interface RawClaimRow extends ViewMetaRowLike, SummaryMarkRow {
  id: string;
  meeting_id?: string | null;
  text: string;
  speaker_person_id?: string | null;
  speaker_name?: string | null;
  anchor_turns?: number[] | null;
  source_quote?: string | null;
}

/** G6.1 · 各方立场（Stage 1 stances） */
export interface RawStanceRow extends ViewMetaRowLike {
  id: string;
  meeting_id?: string | null;
  person_id?: string | null;
  person_name?: string | null;
  stance: 'support' | 'oppose' | 'concern' | 'conditional' | 'proposal';
  text: string;
  reported?: boolean;
  anchor_turns?: number[] | null;
  source_quote?: string | null;
}

/** G6.1 · 议程项与成员 */
export interface RawAgendaItemRow {
  id: string;
  ord: number;
  title: string;
  anchor_turns?: number[] | null;
}
export interface RawAgendaMemberRow {
  agenda_item_id: string;
  node_type: 'decision' | 'commitment' | 'assumption' | 'question' | 'risk' | 'claim' | 'stance';
  node_id: string;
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
  /** G6.1：本场事实 / 立场；旧数据为空 */
  claims?: RawClaimRow[];
  stances?: RawStanceRow[];
  /** G6.1：本场议程项；有数据时按议程项分组，否则走启发式聚类 */
  agenda?: { items: RawAgendaItemRow[]; members: RawAgendaMemberRow[] } | null;
}

export interface TopicBrief {
  sourceEvidence?: TopicSourceExcerpt[];
  id: string;
  /** G6.1：agenda = 抽取的议程项；other = 未挂上议程项的节点；cluster = 旧启发式聚类 */
  kind?: 'agenda' | 'cluster' | 'other';
  agendaItemId?: string | null;
  /** G6.1：只有 1–2 个节点且没有决议 / 立场 / 张力的小议程项，前端折叠 */
  minor?: boolean;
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
    speakerName?: string | null;
  } & SummaryMarkItem>;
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
    } & SummaryMarkItem>;
  } & SummaryMarkItem>;
  stances: Array<{
    personId: string | null;
    name: string;
    stance: 'support' | 'oppose' | 'reserved' | 'mixed' | 'stated' | 'follow_up' | 'alternative' | 'concern' | 'conditional' | 'proposal';
    /** G6.1：抽取得到的显式立场（某人在这件事上的主张 / 赞成 / 反对 / 顾虑 / 条件） */
    statements?: Array<{ id: string; text: string; stance: 'support' | 'oppose' | 'concern' | 'conditional' | 'proposal'; reported: boolean; anchors: number[] }>;
    positions: Array<{ id: string; text: string; reported: boolean; anchors: number[] }>;
    claims: Array<{ id: string; text: string; kind: 'decision' | 'judgment'; anchors: number[] }>;
    concerns: Array<{ id: string; text: string; kind: 'tension' | 'counterfactual' | 'risk'; anchors: number[] }>;
    rejectedAlternatives?: Array<{ id: string; text: string; anchors: number[] }>;
    openQuestions: Array<{ id: string; text: string; status: string; anchors: number[] }>;
    progress: Array<{ id: string; text: string; state: string; progress: number | null; unowned: boolean } & SummaryMarkItem>;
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
  } & SummaryMarkItem>;
  /** G6.1：张力独立成块（此前只有 hasTension 标记 + 立场里的观点引文） */
  tensions?: Array<{ id: string; topic: string; summary: string | null; intensity: number | null; parties: string[]; anchors: number[] }>;
  /** G6.1：没有归属人的判断 / 被否方案（有归属人的仍在 stances 里） */
  unattributed?: Array<{ id: string; text: string; kind: 'judgment' | 'counterfactual'; anchors: number[] }>;
  risks: Array<{
    id: string;
    text: string;
    severity: string | null;
    heat: number | null;
    trend: string | null;
    hasAction: boolean;
    proposedRelationCount: number;
    anchors: number[];
  } & SummaryMarkItem>;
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
