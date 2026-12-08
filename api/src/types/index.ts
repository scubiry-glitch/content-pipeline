// Shared types for MVP

export interface OutlineSection {
  title: string;
  level: number;
  content: string;
  coreQuestion?: string;
  analysisApproach?: string;
  hypothesis?: string;
  dataNeeds?: DataNeed[];
  visualizationPlan?: {
    chartType: string;
    title: string;
    dataMapping: string;
  };
  subsections?: OutlineSection[];
}

export interface DataNeed {
  metric: string;
  searchKeywords: string[];
  priority: 'P0' | 'P1' | 'P2';
  timeRange?: string;
}

export interface DataRequirement {
  type: 'government' | 'industry' | 'academic' | 'expert';
  description: string;
  priority: 'high' | 'medium' | 'low';
  searchKeywords?: string[];
  timeRange?: string;
}

export interface TopicPlan {
  id: string;
  title: string;
  outline: OutlineSection[];
  dataRequirements: DataRequirement[];
  priority: number;
  estimatedTime: number;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CleanData {
  source: string;
  content: string;
  metadata: any;
  quality: number;
  url?: string;
}

export interface AnalysisResult {
  statistics: any;
  trends: any[];
  comparisons: any[];
}

export interface Insight {
  type: 'anomaly' | 'cause' | 'trend' | 'action';
  content: string;
  confidence: number;
  evidence: string[];
}

export interface ResearchReport {
  id: string;
  topicId: string;
  dataPackage: CleanData[];
  analysis: AnalysisResult;
  insights: Insight[];
}

export interface BlueTeamQuestion {
  id?: string;
  expertId: string;
  expertName: string;
  question: string;
  category: string;
  severity: 'high' | 'medium' | 'low';
  suggestedImprovement?: string;
  round?: number;
}

export interface ExpertProfile {
  id: string;
  name: string;
  title: string;
  bio?: string;
  authority_score: number;
  credentials: any;
  domains: any;
  core_viewpoints: any;
  communication_style: string;
  question_patterns: any;
  favorite_frameworks: any;
}

export interface Document {
  id: string;
  topicId: string;
  title: string;
  sections: any[];
  metadata: any;
  version: number;
}

export interface LLMResponse {
  content: string;
  model: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

// Generation types for LLM providers
export interface GenerationParams {
  /** Budgeted jobs reserve exactly one provider invocation. */
  allowFallback?: boolean;
  model?: string;
  /** 本次调用的 provider 覆盖（如 'codex'）；需已注册，否则回退 routing 表 */
  provider?: string;
  temperature?: number;
  maxTokens?: number;
  systemPrompt?: string;
  /** OpenAI 兼容：json_object，需提示词要求输出 JSON */
  responseFormat?: 'json' | 'text';
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  /**
   * 流式生成进度回调，每收到 N 个 token 时触发。
   * @param tokensSoFar 估算累计 token 数
   * @param snippet     最新输出的尾部片段（≤150字符），用于 UI 滚动展示
   * @param cumulative  完整累计 content（仅 streaming provider 提供；非流式 provider 不传）。
   *                    供 oneshot 等需要"实时落库 / 断点续跑"的调用方消费。
   */
  onProgress?: (tokensSoFar: number, snippet: string, cumulative?: string) => void;
  /**
   * 前缀缓存断点：prompt 以此开头时，支持显式缓存的 provider（Anthropic Messages 兼容）
   * 把它拆成单独的 text block 并加 cache_control；其余 provider 忽略（隐式前缀缓存仍可能命中）。
   */
  cachePrefix?: string;
}

export interface GenerationResult {
  content: string;
  /** 推理模型的内部思考过程（可选，前端可展开查看） */
  reasoning?: string;
  model: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    promptTokens?: number;
    completionTokens?: number;
    /** 命中前缀缓存的输入 token（已含在 inputTokens 内） */
    cacheReadTokens?: number;
    /** 写入缓存的输入 token（已含在 inputTokens 内；仅显式缓存的 provider 报告） */
    cacheWriteTokens?: number;
    /** 思考消耗的输出 token（已含在 outputTokens 内） */
    reasoningTokens?: number;
  };
}

// Asset Library types
export interface AssetLibraryItem {
  id: string;
  content: string;
  contentType: string;
  source: string;
  sourceUrl?: string;
  tags: AutoTag[];
  qualityScore: number;
  embedding?: number[];
  metadata?: any;
  createdAt?: Date;
}

export interface AutoTag {
  tag: string;
  confidence: number;
  method: string;
}

export interface QualityFactors {
  completeness: number;
  credibility: number;
  relevance: number;
  timeliness: number;
  sourceCredibility?: number;
  freshness?: number;
}
