// Meeting Notes Module — 统一导出 + 工厂函数
// 嵌入式: import { createMeetingNotesEngine } from './modules/meeting-notes'
// 独立部署: import { createStandaloneServer } from '@content-pipeline/meeting-notes'

import { MeetingNotesEngine } from './MeetingNotesEngine.js';
import { createRouter } from './router.js';
import type {
  MeetingNotesDeps,
  MeetingNotesOptions,
  StandaloneConfig,
} from './types.js';

// ===== 工厂函数 =====

export function createMeetingNotesEngine(
  deps: MeetingNotesDeps,
  options?: MeetingNotesOptions,
): MeetingNotesEngine {
  return new MeetingNotesEngine(deps, options);
}

export async function createStandaloneServer(config: StandaloneConfig): Promise<{
  start: () => Promise<void>;
  stop: () => Promise<void>;
}> {
  const { createStandalone } = await import('./standalone.js');
  return createStandalone(config);
}

// ===== 导出 =====

export { MeetingNotesEngine } from './MeetingNotesEngine.js';
export { createRouter } from './router.js';

// Adapters
export { LocalEventBus } from './adapters/local-event-bus.js';
export { PostgresTextSearch } from './adapters/postgres-text-search.js';
export {
  createLocalAssetsAiAdapter,
  createNoopAssetsAiAdapter,
} from './adapters/pipeline.js';

// Types
export type {
  MeetingNotesDeps,
  MeetingNotesOptions,
  StandaloneConfig,
  DatabaseAdapter,
  LLMAdapter,
  EmbeddingAdapter,
  TextSearchAdapter,
  EventBusAdapter,
  ExpertsAdapter,
  ExpertApplicationAdapter,
  AssetsAiAdapter,
  ScopeKind,
  AxisName,
  Preset,
  RunState,
  RunTrigger,
  ScopeRef,
  EnqueueRunRequest,
  RunRecord,
  AxisVersionRef,
} from './types.js';

export { MEETING_NOTES_EVENTS } from './types.js';

export { readPlanningLedger } from './l3/planningLedger.js';
export { readCommitmentTriage, type CommitmentTriage, type TriageCommitment } from './l3/commitmentTriage.js';
// CEO 只读消费（ADR-006 P0.8 契约：跨模块只经 index）：全景轴清单、节点文本相似度
export { ALL_PRODUCES, ALL_CONSUMES } from './axes/registry.js';
export { textSimilarity } from './runs/nodeIdentity.js';
// ADR-007 G0.1：CEO 入队 mn_runs 的唯一写入口 + 人名判定工具（罗盘 Atlas 证据用）
export { ceoRunInsertFromClaimed, type CeoRunInsertSource } from './runs/ceoRunInsert.js';
export { identifiableName } from './review/participantLane.js';
export { isLikelyNonPerson } from './parse/participantExtractor.js';

// L3 View Reader with ViewMeta (ADR-006 P1.4)
export {
  readL3View,
  type L3ViewName,
  type ReadL3ViewParams,
  type ReadL3ViewResult,
} from './l3/viewReader.js';

// Topic-First View Service (ADR-006 P2.2)
export {
  getMeetingTopicBriefs,
  getScopeTopicBriefs,
} from './l3/topicBriefService.js';
export {
  assembleTopicBriefs,
  bigramJaccard,
  type TopicBrief,
  type TopicBriefsResult,
} from './l3/topicCluster.js';

// Person Dossier Service (ADR-006 P2.4)
export {
  getPersonDossier,
  listPeopleV1,
  type PersonDossierOptions,
  type PersonDossierResult,
} from './l3/personDossierService.js';

// Inline Review Services for /api/v1 (ADR-006 P2.5)
export {
  listRelationsForReview,
  confirmRelation,
  rejectRelation,
  type ReviewRelation,
} from './review/relationReviewService.js';
export {
  listUnresolvedMentions,
  bindUnresolvedMention,
  createPersonFromMention,
} from './review/unresolvedReviewService.js';
export {
  bindUnownedCommitment,
  type BindUnownedCommitmentResult,
} from './review/inlineReviewService.js';
export {
  setCommitmentStatus,
  batchTriageCommitments,
  CommitmentStatusError,
  COMMITMENT_MANUAL_STATUSES,
  type CommitmentManualStatus,
  type SetCommitmentStatusResult,
  type BatchTriageMode,
  type BatchTriageInput,
  type BatchTriageResult,
} from './review/commitmentStatusService.js';

export { repairAttendance } from './runs/staged/attendanceWorker.js';
export { readMeetingSignals } from './researchSignals.js';

export { pilotMeetings } from './scope/autoScope.js';
export { readStorylineContext } from './scope/subjectGrowth.js';
export { readStorylineLedger, readIssueLinks } from './l3/storylineLedger.js';
export { registerLedgerHistory } from './routes/continuity.js';
export { readReportExcerpts } from './l3/reportExcerpts.js';
export { readBusinessRelations, type BusinessEdge } from './l3/businessRelations.js';
export { visibleFamilies } from './scope/visibleFamilies.js';
export { runFocusedAsk } from './ask/focusedAsk.js';
