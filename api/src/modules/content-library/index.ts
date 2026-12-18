// Content Library — 统一导出 + 工厂函数
// 嵌入式: import { createContentLibraryEngine } from './modules/content-library'
// 独立部署: import { createContentLibraryEngine, createStandaloneServer } from 'content-library'

import { ContentLibraryEngine } from './ContentLibraryEngine.js';
import { createRouter } from './router.js';
import type { ContentLibraryDeps, ContentLibraryOptions, StandaloneConfig } from './types.js';

// ===== 工厂函数 =====

/**
 * 创建 ContentLibraryEngine 实例
 * @param deps 外部依赖（通过 Adapter 注入）
 * @param options 可选配置
 */
export function createContentLibraryEngine(
  deps: ContentLibraryDeps,
  options?: ContentLibraryOptions
): ContentLibraryEngine {
  return new ContentLibraryEngine(deps, options);
}

/**
 * 创建独立部署服务器
 * 用于模块拆分为独立微服务时
 */
export async function createStandaloneServer(config: StandaloneConfig): Promise<{
  start: () => Promise<void>;
  stop: () => Promise<void>;
}> {
  // 动态导入以避免嵌入模式下的不必要依赖
  const { createStandalone } = await import('./standalone.js');
  return createStandalone(config);
}

// ===== 导出 =====

export { ContentLibraryEngine } from './ContentLibraryEngine.js';
export { createRouter } from './router.js';
export { startContentExchangeWorker } from './moments/worker.js';
export { momentRoutes } from './moments/router.js';
export { momentKindLabels, type MomentKind } from './moments/types.js';
export {
  SONG_CARD_ART_STYLE,
  composeMomentCardScene,
  ensureMomentCardArt,
  type MomentSceneInput,
  type EnsureMomentCardArtOptions,
  type MomentCardArtResult,
} from './moments/cardArt.js';
export {
  MOMENT_DAILY_PUSHED_EVENT,
  momentPushClock,
  isMomentPushWindow,
  buildMomentFeishuCard,
  pushDailyMomentToFeishu,
  type MomentCardInput,
  type MomentDailyPushOptions,
  type MomentDailyPushResult,
} from './moments/dailyPush.js';

// Adapters
export { PostgresTextSearch } from './adapters/postgres-text-search.js';
export { LocalEventBus } from './adapters/local-event-bus.js';
export { RedisEventBus } from './adapters/redis-event-bus.js';

// Types
export type {
  ContentLibraryDeps,
  ContentLibraryOptions,
  StandaloneConfig,
  DatabaseAdapter,
  LLMAdapter,
  EmbeddingAdapter,
  TextSearchAdapter,
  EventBusAdapter,
  StorageAdapter,
  ContentFact,
  ContentEntity,
  EntityType,
  ContentFactsPage,
  ContentEntitiesPage,
  ContentBelief,
  Contradiction,
  TieredContent,
  TierLevel,
  TierL0,
  TierL1,
  TierL2,
  HybridSearchRequest,
  HybridSearchResult,
  SearchResultItem,
  TopicRecommendation,
  TopicRecommendationsPage,
  TrendSignal,
  DeltaReport,
  KnowledgeCard,
  ConsensusMap,
  ProductionExperience,
} from './types.js';

export { CONTENT_LIBRARY_EVENTS } from './types.js';
export {
  getKnowledgeDailyDigest,
  buildKnowledgeDailyDigestCard,
  collectDigestEgressItems,
} from './ceoBridge/dailyDigest.js';
export type { KnowledgeDailyDigest } from './ceoBridge/dailyDigest.js';

export { documentFormat, extractDocument, type DocumentSourceAdapter } from './documents/extract.js';
export { findDocument, storeDocument } from './documents/store.js';

// Singleton
export { initContentLibraryEngineSingleton, getContentLibraryEngine, isContentLibraryInitialized } from './singleton.js';

// Pipeline Adapter
export { createContentLibraryPipelineDeps } from './adapters/pipeline.js';

// Scheduler
export { ContentLibraryScheduler, startContentLibraryScheduler } from './scheduler.js';
export type { SchedulerConfig } from './scheduler.js';

export { readStageRelations, type StageRelation, readStageEndpoints, type StageEndpoint, readMeetingSubjectFacts, readTypedMeetingSubjects, type TypedMeetingSubject, type MeetingSubjectFact } from './facts/meetingSubjectFacts.js';

// Facts Ingestion (ADR-006 P0.7 — 唯一 content_facts 写入公开接口)
export {
  ingestFacts,
  type IngestFactsQueryClient,
  type IngestFactInput,
  type IngestFactsSource,
  type IngestFactsResult,
} from './facts/ingestFacts.js';

// Wiki Frontmatter 公开工具（P1.1 将迁入 kernel/wiki）
export { renderFrontmatter } from './wiki/wikiFrontmatter.js';

// Storylines (ADR-006 P4.4 — 议题谱系 / 故事线唯一写入方；读走视图 v_content_storyline_lineage)
export {
  ingestTopicLineage,
  remapStorylineMeetings,
  decayStorylineHealth,
  type IngestTopicLineageArgs,
  type IngestTopicLineageResult,
} from './storylines/repository.js';
export { editStoryline } from './storylines/detailActions.js';
export { moveGraphLine } from './storylines/aggregationRepository.js';
export { inferLineCausality, classifyDomain, type LineCausality, type DomainCausality } from './storylines/causality.js';
export { getLineCausality, getDomainCausality } from './storylines/causalityRepository.js';
export { explainLineCausality, getDomainCausalGraph, storylineMemberHash } from './storylines/causalityExplain.js';
export {
  semanticGroupTopics,
  applySemanticGroups,
  parseSemanticGroups,
  tryParseSemanticGroups,
  questionSetHash,
  type SemanticQuestion,
  type SemanticGroup,
  type SemanticGroupResult,
} from './storylines/semanticMerge.js';
export { routerLlm } from './storylines/routerLlm.js';
// ADR-006 阶段 2b：会议模块的分组建议读故事线投影
export { loadKnowledgeProjection } from './views/projection.js';
export {
  mergeStoryline,
  topicKey,
  type TopicLineageInput,
  type StorylineState,
  type StorylineMember,
} from './storylines/engine.js';

// Cross-source search + consensus graph (ADR-006 P4.6，按工作区过滤)
export { searchKnowledge, type KnowledgeSearchHit, type KnowledgeSourceKind } from './retrieval/knowledgeSearch.js';
export { loadConsensusGraph, buildConsensusGraph, type ConsensusGraph } from './retrieval/consensusGraph.js';

// CEO 知识简报（ADR-006 P5.3 — CEO 读取 App 2 的唯一公开接口）
export {
  getCeoKnowledgeBrief,
  getStrategicGaps,
  getExternalEvidence,
  getExpertFeedbackLoop,
  deriveStrategicGaps,
  type CeoKnowledgeBrief,
  type StrategicGap,
  type ExternalEvidence,
  type ExpertLoopRow,
} from './ceoBridge/knowledgeBrief.js';
export {
  listDerivedExternalStakeholders,
  listKnowledgeBaseSignals,
  collectKbExternalTopics,
  classifyExternalStakeholderKind,
  computeExternalStakeholderHeat,
  isNoiseEntityName,
  isStopKbTopic,
  type StakeholderKind,
  type DerivedStakeholder,
  type KbExternalSignal,
  type KbAssetRef,
  type KbExternalTopic,
  type KbExternalCorpus,
} from './ceoBridge/situationFeed.js';
export {
  getBoardroomDocumentFeed,
  buildBoardroomFeed,
  classifyBoardroomDoc,
  boardroomFamilyKey,
  BOARDROOM_FEED_LIMITS,
  type BoardroomDocKind,
  type BoardroomDocItem,
  type BoardroomDocumentFeed,
} from './ceoBridge/boardroomFeed.js';

// pipelineQC（ADR-006 P5.4）
export { QC_DIMENSIONS, buildCard, evaluateDimension, type QcCard, type QcResult } from './qc/dimensions.js';
export { runPipelineQcAll, runPipelineQcForWorkspace, listQcDaily } from './qc/runner.js';
export { startPipelineQcScheduler } from './qc/scheduler.js';
export {
  evaluateGoldStandards,
  summarizeQcHistory,
  listGoldStandards,
  upsertGoldStandard,
  deleteGoldStandard,
  getQcHistoryReport,
  type GoldStandardRow,
  type GoldStandardEvalReport,
  type QcHistorySummary,
} from './qc/goldStandards.js';

// Capability × Project Matrix (ADR-006 P4.5)
export { buildCapabilityMatrix, assembleMatrix, type CapabilityMatrix } from './matrix/capabilityMatrix.js';

// Private Entity Aliases (ADR-006 P1.2)
export {
  addPrivateEntityAliases,
  listPrivateEntityAliases,
  getMergedEntityAliases,
  findEntityIdByPrivateAlias,
} from './consolidation/entityAliases.js';
export { EntityResolver, type ResolveEntityOptions } from './consolidation/entityResolver.js';

export { runContentModelJob, type ModelJobInput, type ModelJobResult } from './model/jobs.js';
export {
  STORYLINE_SYNTHESIS_REVISION,
  extractPrecomputedEnrichments,
  synthesizeStoryline,
  runBatchStorylineSynthesis,
  synthesizeStorylineByKey,
  type StorylineSynthesisMember,
  type StorylineSynthesisResult,
  type PrecomputedEnrichmentBundle,
} from './storylines/synthesis.js';
export {
  DISCUSSION_ANALYSIS_REVISION,
  matchRelatedDocuments,
  deterministicDiscussionAnalysis,
  analyzeDiscussionDeep,
  analyzeDiscussionByAssetId,
  type DiscussionInput,
  type RelatedDocumentCandidate,
  type RelatedDocumentMatch,
  type DiscussionDeepAnalysisResult,
} from './discussions/deepAnalysis.js';
export {
  INFOGRAPHIC_REVISION,
  buildDeterministicInfographicSvg,
  generateStorylineInfographic,
  generateStorylineInfographicByKey,
  type InfographicMemberInput,
  type GenerateInfographicInput,
  type InfographicGenerationResult,
} from './storylines/infographic.js';

// CEO Goal Board & Global Aggregate Bridge (ADR-006 A5.2 — 公开只读接口)
export {
  buildGoalBoardAndAggregate,
  readCeoGoalBoardAndAggregate,
  type CeoGoalBoardAggregate,
  type GoalBoardItem,
  type GoalBoardProjectionInput,
  type PendingFactCheckItem,
  type UnresolvedTensionItem,
} from './ceoBridge/goalBoard.js';

// CEO OKR Coverage & Concept Anchoring Bridge (ADR-006 A5.1 — 公开接口)
export {
  computeOkrCoverage,
  expandDashboardOkrRows,
  importOkrConfig,
  setOkrPreferredLine,
  readCeoOkrCoverage,
  type OkrCoverageStatus,
  type OkrKrConfig,
  type OkrStorylineSnapshot,
  type OkrMatchedLine,
  type OkrKrCoverageItem,
  type OkrObjectiveCoverage,
  type OkrCoverageSummary,
  type OkrCoverageReport,
  type CeoOkrCoverageResponse,
  type ImportOkrConfigResult,
} from './ceoBridge/okrCoverage.js';

export { bellaArtwork } from './infographics/bellaArtwork.js';
export { readDocumentSignals } from './researchSignals.js';
export { recordStorylineGrowth } from './storylines/recordGrowth.js';
export { readLedgerReferences } from './views/ledgerReferences.js';
export { memoryLineHints } from './storylines/memoryHints.js';
