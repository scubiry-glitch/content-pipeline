import { usesMeetingExchange } from './meetingExchange.js';
// LLM Provider exports and Router

import { LLMProvider } from './base';
import { ClaudeProvider } from './claude';
import { OpenAIProvider } from './openai';
import { ClaudeCodeProvider, isClaudeCodeEnvironment, getClaudeCodeModel, createClaudeProvider } from './claudeCode';
import { KimiProvider } from './kimi';
import { DashboardLlmProvider } from './dashboardLlm';
import { SiliconFlowProvider } from './siliconFlow';
import { VolcanoEngineProvider } from './volcanoEngine';
import { CodexProvider, codexCliAvailable } from './codex';
import { ZhipuProvider, zhipuKeyFromEnv } from './zhipu';
import { ClaudeCliLLMProvider } from './claudeCliLlm';
import { PiCliLLMProvider } from './piCliLlm';
import { GenerationParams, GenerationResult } from '../types/index.js';

export { LLMProvider, ClaudeProvider, OpenAIProvider, ClaudeCodeProvider, KimiProvider, DashboardLlmProvider, SiliconFlowProvider, VolcanoEngineProvider };
export { isClaudeCodeEnvironment, getClaudeCodeModel, createClaudeProvider };

// Mock provider for demo/testing
export { MockProvider } from './mock';

// Task type to optimal model mapping
export interface ModelRoutingRule {
  taskType: string;
  priority: 'quality' | 'speed' | 'cost';
  preferredProvider: string;
  fallbackProvider?: string;
}

export class LLMRouter {
  private providers: Map<string, LLMProvider> = new Map();
  private routingRules: ModelRoutingRule[] = [
    // 主模型切换到 Volcano Engine，SiliconFlow/Kimi 兜底
    { taskType: 'planning', priority: 'quality', preferredProvider: 'volcano-engine', fallbackProvider: 'siliconflow' },
    { taskType: 'analysis', priority: 'quality', preferredProvider: 'volcano-engine', fallbackProvider: 'siliconflow' },
    { taskType: 'blue_team_review', priority: 'quality', preferredProvider: 'volcano-engine', fallbackProvider: 'siliconflow' },
    { taskType: 'writing', priority: 'quality', preferredProvider: 'volcano-engine', fallbackProvider: 'siliconflow' },
    { taskType: 'content_library', priority: 'quality', preferredProvider: 'volcano-engine', fallbackProvider: 'siliconflow' },
    // expert_library 主走 volcano-engine（deepseek-v3-2-251201）。
    // siliconflow 余额不足 2026-07-22 起切回 volcano-engine 为主。
    // 历史决定不用 kimi-for-coding：推理模型对长 prompt + 大 JSON 输出场景不收敛（5min 超时仍出不来 content）。
    { taskType: 'expert_library', priority: 'quality', preferredProvider: 'volcano-engine', fallbackProvider: 'siliconflow' },
    { taskType: 'summarization', priority: 'speed', preferredProvider: 'volcano-engine', fallbackProvider: 'siliconflow' },
    { taskType: 'tagging', priority: 'speed', preferredProvider: 'volcano-engine', fallbackProvider: 'siliconflow' },
    { taskType: 'embedding', priority: 'cost', preferredProvider: 'siliconflow' },
    { taskType: 'health_check', priority: 'speed', preferredProvider: 'volcano-engine', fallbackProvider: 'siliconflow' },
  ];

  // Model configs for different priorities
  private modelConfigs: Record<string, Record<string, string>> = {
    'dashboard-llm': {
      quality: 'k2p5',
      speed: 'k2p5',
      cost: 'k2p5',
    },
    siliconflow: {
      quality: 'Pro/deepseek-ai/DeepSeek-V3.2',
      speed: 'Qwen/Qwen2.5-7B-Instruct',
      cost: 'Qwen/Qwen2.5-7B-Instruct',
    },
    'volcano-engine': {
      quality: 'deepseek-v3-2-251201',
      speed: 'deepseek-v3-2-251201',
      cost: 'deepseek-v3-2-251201',
    },
    kimi: {
      quality: 'kimi-for-coding',
      speed: 'kimi-for-coding',
      cost: 'kimi-for-coding',
    },
    claude: {
      quality: process.env.ANTHROPIC_MODEL?.trim() || 'claude-3-opus-20240229',
      speed: process.env.ANTHROPIC_MODEL?.trim() || 'claude-3-sonnet-20240229',
      cost: process.env.ANTHROPIC_MODEL?.trim() || 'claude-3-haiku-20240307',
    },
    'claude-code': {
      quality: getClaudeCodeModel(),
      speed: getClaudeCodeModel(),
      cost: getClaudeCodeModel(),
    },
    openai: {
      quality: 'gpt-4-turbo',
      speed: 'gpt-3.5-turbo',
      cost: 'gpt-3.5-turbo',
    },
  };

  registerProvider(provider: LLMProvider): void {
    this.providers.set(provider.getName(), provider);
  }

  async generate(
    prompt: string,
    taskType: string = 'default',
    customParams?: GenerationParams
  ): Promise<GenerationResult> {
    // per-call provider 覆盖：customParams.provider 已注册时直接用它，不查 routing 表
    const providerOverride = customParams?.provider?.trim();
    if (usesMeetingExchange() && (providerOverride !== 'claude-cli' || !this.providers.has(providerOverride))) {
      throw Error('Meeting exchange provider denied');
    }
    if (providerOverride) {
      const ov = this.providers.get(providerOverride);
      if (ov) {
        console.log(`[LLM Router] params.provider='${providerOverride}' override (task=${taskType})`);
        return ov.generate(prompt, customParams);
      }
      console.warn(`[LLM Router] params.provider='${providerOverride}' 未注册，回退 routing 表 (task=${taskType})`);
    }

    const rule = this.routingRules.find(r => r.taskType === taskType) || {
      taskType: 'default',
      priority: 'quality',
      preferredProvider: 'volcano-engine',
      fallbackProvider: 'siliconflow',
    };

    const preferredProv = this.providers.get(rule.preferredProvider);
    const fallbackName = rule.fallbackProvider;
    const fallbackProv = fallbackName ? this.providers.get(fallbackName) : undefined;

    let primary: LLMProvider;
    let primaryModel: string | undefined;
    /** 本次请求是否优先走了 routing 表里的首选 provider（失败时可再试 fallback） */
    let triedPreferred: boolean;

    if (preferredProv) {
      primary = preferredProv;
      primaryModel = this.modelConfigs[rule.preferredProvider]?.[rule.priority];
      triedPreferred = true;
    } else if (fallbackProv) {
      primary = fallbackProv;
      primaryModel = fallbackName
        ? this.modelConfigs[fallbackName]?.[rule.priority]
        : undefined;
      triedPreferred = false;
    } else {
      const available = Array.from(this.providers.values())[0];
      if (!available) {
        throw new Error('No LLM provider available');
      }
      const params: GenerationParams = {
        ...customParams,
        model: customParams?.model,
      };
      return available.generate(prompt, params);
    }

    // customParams.model 是调用方对"主 provider"的强制 model（比如 oneshot 的 MN_ONESHOT_MODEL），
    // 跨 provider 不可移植。fallback 必须用 fallback provider 自己的默认 model，否则会出现
    // "Volcano 收到 SiliconFlow 模型名 → 404" 这种 bug。
    const buildParams = (model: string | undefined, useCustomModel: boolean): GenerationParams => ({
      ...customParams,
      model: (useCustomModel ? customParams?.model : undefined) || model,
    });

    try {
      return await primary.generate(prompt, buildParams(primaryModel, true));
    } catch (err) {
      if (
        customParams?.allowFallback !== false && triedPreferred &&
        fallbackProv &&
        fallbackProv !== primary &&
        fallbackName
      ) {
        const fbModel = this.modelConfigs[fallbackName]?.[rule.priority];
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(
          `[LLM Router] ${rule.preferredProvider} failed, trying ${fallbackName} (model=${fbModel ?? 'provider-default'}):`,
          msg
        );
        return await fallbackProv.generate(prompt, buildParams(fbModel, false));
      }
      throw err;
    }
  }

  async complete(params: {
    messages: Array<{ role: string; content: string }>;
    temperature?: number;
    max_tokens?: number;
  }): Promise<GenerationResult> {
    // Convert messages to a single prompt for providers that don't support chat
    const prompt = params.messages.map(m => `${m.role}: ${m.content}`).join('\n\n');
    return this.generate(prompt, 'default', {
      temperature: params.temperature,
      maxTokens: params.max_tokens,
    });
  }

  async embed(text: string, providerName: string = 'openai'): Promise<number[]> {
    const provider = this.providers.get(providerName);
    if (!provider) {
      throw new Error(`Provider ${providerName} not found for embedding`);
    }
    return provider.embed(text);
  }

  async checkHealth(): Promise<Record<string, boolean>> {
    const results: Record<string, boolean> = {};
    for (const [name, provider] of this.providers) {
      results[name] = await provider.checkHealth();
    }
    return results;
  }

  getAvailableProviders(): string[] {
    return Array.from(this.providers.keys());
  }

  getProvider(name: string): LLMProvider | undefined {
    return this.providers.get(name);
  }

  // --- 配置管理 API (供前端配置页使用) ---

  getRoutingRules(): ModelRoutingRule[] {
    return [...this.routingRules];
  }

  getModelConfigs(): Record<string, Record<string, string>> {
    return JSON.parse(JSON.stringify(this.modelConfigs));
  }

  updateRoutingRule(taskType: string, updates: Partial<Omit<ModelRoutingRule, 'taskType'>>): boolean {
    const rule = this.routingRules.find(r => r.taskType === taskType);
    if (!rule) return false;
    if (updates.priority) rule.priority = updates.priority;
    if (updates.preferredProvider !== undefined) rule.preferredProvider = updates.preferredProvider;
    if (updates.fallbackProvider !== undefined) rule.fallbackProvider = updates.fallbackProvider;
    return true;
  }

  updateModelConfig(provider: string, priority: string, model: string): void {
    if (!this.modelConfigs[provider]) {
      this.modelConfigs[provider] = { quality: model, speed: model, cost: model };
    } else {
      this.modelConfigs[provider][priority] = model;
    }
  }

  /** 打印路由决策日志 */
  printRoutingTable(): void {
    console.log('[LLM Router] Task routing table:');
    for (const rule of this.routingRules) {
      const hasPreferred = this.providers.has(rule.preferredProvider);
      const hasFallback = rule.fallbackProvider ? this.providers.has(rule.fallbackProvider) : false;
      const activeProvider = hasPreferred ? rule.preferredProvider : (hasFallback ? rule.fallbackProvider : 'any');
      const model = hasPreferred
        ? this.modelConfigs[rule.preferredProvider]?.[rule.priority]
        : (hasFallback && rule.fallbackProvider ? this.modelConfigs[rule.fallbackProvider]?.[rule.priority] : 'default');
      console.log(`  ${rule.taskType} → ${activeProvider} (${model || 'default'})`);
    }
  }
}

// Singleton instance
let routerInstance: LLMRouter | null = null;

export function getLLMRouter(): LLMRouter {
  if (!routerInstance) {
    routerInstance = new LLMRouter();
    // The standalone Mini coordinator starts without the HTTP server's initLLMRouter().
    if (usesMeetingExchange()) routerInstance.registerProvider(new ClaudeCliLLMProvider());
  }
  return routerInstance;
}

export interface LLMRouterConfig {
  claudeApiKey?: string;
  openaiApiKey?: string;
  kimiApiKey?: string;
  dashboardLlmToken?: string; // Dashboard LLM API Token
  dashboardLlmBaseUrl?: string; // Dashboard LLM API Base URL
  siliconFlowApiKey?: string; // SiliconFlow API Key
  volcanoApiKey?: string; // 火山引擎 API Key
  useClaudeCode?: boolean; // 强制使用Claude Code环境
  embeddingProvider?: 'openai' | 'claude' | 'siliconflow';
}

export function initLLMRouter(config?: LLMRouterConfig): LLMRouter {
  const router = new LLMRouter();
  const cfg = config || {};

  // 注册所有可用的 Provider（独立判断，不再互斥）
  // Dashboard LLM
  if (cfg.dashboardLlmToken || process.env.LLM_API_TOKEN) {
    console.log('[LLM Router] 注册 Dashboard LLM Provider');
    router.registerProvider(new DashboardLlmProvider(cfg.dashboardLlmToken, cfg.dashboardLlmBaseUrl));
  }

  // SiliconFlow (DeepSeek/Qwen)
  if (cfg.siliconFlowApiKey || process.env.SILICONFLOW_API_KEY) {
    console.log('[LLM Router] 注册 SiliconFlow Provider');
    router.registerProvider(new SiliconFlowProvider(cfg.siliconFlowApiKey));
  }

  // 火山引擎 (豆包 DeepSeek)
  if (cfg.volcanoApiKey || process.env.VOLCANO_API_KEY) {
    console.log('[LLM Router] 注册 Volcano Engine Provider');
    router.registerProvider(new VolcanoEngineProvider(cfg.volcanoApiKey));
  }

  // Kimi
  if (cfg.kimiApiKey || process.env.KIMI_API_KEY) {
    console.log('[LLM Router] 注册 Kimi Provider');
    router.registerProvider(new KimiProvider(cfg.kimiApiKey));
  }

  const resolvedClaudeKey =
    (cfg.claudeApiKey && String(cfg.claudeApiKey).trim()) ||
    process.env.CLAUDE_API_KEY ||
    process.env.ANTHROPIC_API_KEY ||
    process.env.ANTHROPIC_AUTH_TOKEN?.trim();

  // Claude Code 环境（仅当没有任何显式 Claude 凭证时，避免脚本场景 AUTH_TOKEN 被误判）
  if (cfg.useClaudeCode || (!resolvedClaudeKey && isClaudeCodeEnvironment())) {
    console.log('[LLM Router] 使用 Claude Code 环境提供的模型');
    router.registerProvider(new ClaudeCodeProvider());
  }
  // Claude / Kimi（显式 Key）
  else if (resolvedClaudeKey) {
    if (resolvedClaudeKey.startsWith('sk-kimi')) {
      if (!router.getProvider('kimi')) {
        console.log('[LLM Router] 检测到 Kimi API Key，注册 Kimi Provider');
        router.registerProvider(new KimiProvider(resolvedClaudeKey));
      }
    } else {
      router.registerProvider(new ClaudeProvider(resolvedClaudeKey));
    }
  }

  // OpenAI (用于 Embedding 等)
  if (cfg.openaiApiKey || process.env.OPENAI_API_KEY) {
    router.registerProvider(new OpenAIProvider(cfg.openaiApiKey || process.env.OPENAI_API_KEY!));
  }

  // Codex CLI（本地 codex exec，OpenAI Codex 模型）· 默认注册但不进 routing 表，
  // 仅当 run 显式指定 provider='codex'（params.provider）时使用；CODEX_CLI_ENABLED=false 关闭
  if (process.env.CODEX_CLI_ENABLED !== 'false' && codexCliAvailable()) {
    console.log('[LLM Router] 注册 Codex Provider (codex exec)');
    router.registerProvider(new CodexProvider());
  }

  // 智谱原生端点（隐式前缀缓存）· 最后注册：不进 routing 表，也不会成为「第一个可用」兜底；
  // 只在调用方显式指定 provider='zhipu' 时使用
  if (zhipuKeyFromEnv()) {
    console.log('[LLM Router] 注册 Zhipu Provider（原生端点，仅 provider=zhipu 时使用）');
    router.registerProvider(new ZhipuProvider());
  }

  // claude CLI 作为普通 LLM（OAuth 直连 Anthropic，prompt cache 可靠）· 只在 MN_STAGED_LLM=claude-cli 时注册，
  // 最后注册、不进 routing 表，仅 provider='claude-cli' 的调用使用
  // staged 的本地 LLM 引擎（MN_STAGED_LLM）· 不进路由表，仅显式 provider 调用使用；
  // pi-cli：pi -p 优先（bella/GLM），claude CLI 兜底（兜底实例自带 429 → Bella DeepSeek latch 政策）
  const stagedProviders: string[] = [];
  const stagedLlm = process.env.MN_STAGED_LLM?.trim();
  if (stagedLlm === 'claude-cli') {
    router.registerProvider(new ClaudeCliLLMProvider({ log: console.warn.bind(console) }));
    stagedProviders.push('claude-cli');
  }
  if (stagedLlm === 'pi-cli') {
    router.registerProvider(new PiCliLLMProvider({
      log: console.warn.bind(console),
      fallback: new ClaudeCliLLMProvider({ log: console.warn.bind(console) }),
    }));
    stagedProviders.push('pi-cli');
  }
  if (stagedProviders.length) {
    console.log(`[LLM Router] 注册 staged Providers: ${stagedProviders.join(', ')}（MN_STAGED_LLM，不进路由表）`);
  }

  // 确保至少有一个 Provider
  if (router.getAvailableProviders().length === 0) {
    throw new Error(
      '未配置任何 LLM Provider。请设置以下环境变量之一:\n' +
      '  - LLM_API_TOKEN (Dashboard LLM)\n' +
      '  - SILICONFLOW_API_KEY (SiliconFlow - DeepSeek/Qwen)\n' +
      '  - VOLCANO_API_KEY (火山引擎 - 豆包 DeepSeek)\n' +
      '  - KIMI_API_KEY (Kimi)\n' +
      '  - ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN (Claude 或兼容网关)\n' +
      '  - OPENAI_API_KEY\n' +
      '或在 Claude Code 环境中运行'
    );
  }

  console.log('[LLM Router] 可用 Providers:', router.getAvailableProviders().join(', '));

  // 配置了 Anthropic 兼容网关（含 DeepSeek /anthropic）时：除 embedding 外全部任务优先 claude
  const expertLibOverride = process.env.MN_EXPERT_LIBRARY_PROVIDER?.trim().toLowerCase();
  const preferClaudeGateway =
    expertLibOverride !== 'siliconflow' &&
    expertLibOverride !== 'volcano-engine' &&
    (expertLibOverride === 'claude' || !!process.env.ANTHROPIC_BASE_URL?.trim());
  if (preferClaudeGateway && router.getProvider('claude')) {
    const fb = router.getProvider('volcano-engine')
      ? 'volcano-engine'
      : router.getProvider('siliconflow')
        ? 'siliconflow'
        : undefined;
    const patch: Partial<Omit<ModelRoutingRule, 'taskType'>> = { preferredProvider: 'claude' };
    if (fb) patch.fallbackProvider = fb;
    for (const rule of router.getRoutingRules()) {
      if (rule.taskType === 'embedding') continue;
      router.updateRoutingRule(rule.taskType, patch);
    }
    console.log(
      `[LLM Router] 全任务 → claude 优先（model=${process.env.ANTHROPIC_MODEL?.trim() || 'provider-default'}；ANTHROPIC_BASE_URL 或 MN_EXPERT_LIBRARY_PROVIDER=claude）`,
    );
  }

  // 打印路由决策表
  router.printRoutingTable();

  routerInstance = router;
  return router;
}
