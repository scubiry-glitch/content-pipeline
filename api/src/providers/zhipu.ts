// 智谱 GLM 原生端点 Provider（OpenAI 兼容 /api/paas/v4/chat/completions）
//
// 为什么不复用 claude provider 走 /api/anthropic：实测（2026-12-07）Anthropic 兼容端点不做前缀缓存
// （带 cache_control 也是 cache_read_input_tokens=0），原生端点有隐式前缀缓存（命中计入
// usage.prompt_tokens_details.cached_tokens）。只在调用方显式指定 provider='zhipu' 时使用，
// 不进 routing 表、不影响默认 provider。
//
// 环境变量：ZHIPU_API_KEY（缺省时若 ANTHROPIC_BASE_URL 指向 bigmodel.cn 则复用 ANTHROPIC_AUTH_TOKEN）、
// ZHIPU_BASE_URL（默认 https://open.bigmodel.cn/api/paas/v4）、ZHIPU_MODEL（默认 glm-5.3-flash）、
// ZHIPU_THINKING=enabled 开启思考（默认关闭：思考会占 max_tokens，长 JSON 输出易被饿空）。

import { LLMProvider, fetchWithTimeout } from './base';
import { GenerationParams, GenerationResult } from '../types/index.js';

const DEFAULT_ZHIPU_BASE = 'https://open.bigmodel.cn/api/paas/v4';

export function zhipuKeyFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const direct = env.ZHIPU_API_KEY?.trim();
  if (direct) return direct;
  if (/bigmodel\.cn/i.test(env.ANTHROPIC_BASE_URL ?? '')) return env.ANTHROPIC_AUTH_TOKEN?.trim() ?? '';
  return '';
}

export class ZhipuProvider extends LLMProvider {
  constructor(apiKey?: string, baseUrl?: string) {
    super('zhipu', apiKey ?? zhipuKeyFromEnv(), (baseUrl?.trim() || process.env.ZHIPU_BASE_URL?.trim() || DEFAULT_ZHIPU_BASE).replace(/\/+$/, ''));
  }

  private model(params?: GenerationParams): string {
    if (params?.model && /^glm/i.test(params.model)) return params.model;
    return process.env.ZHIPU_MODEL?.trim() || 'glm-5.3-flash';
  }

  async generate(prompt: string, params?: GenerationParams): Promise<GenerationResult> {
    const model = this.model(params);
    const thinking = String(process.env.ZHIPU_THINKING ?? '').trim() === 'enabled' ? 'enabled' : 'disabled';
    // 官方建议：长文档放 system、变化部分放 user（隐式缓存按重复的长前缀命中）。
    // prompt 以 cachePrefix 开头时，把前缀并进 system 消息，user 只留余下部分。
    const prefix = params?.cachePrefix;
    const usePrefix = !!prefix && !!prompt && prompt.startsWith(prefix);
    const systemText = [params?.systemPrompt ?? '', usePrefix ? prefix! : ''].filter(Boolean).join('\n\n');
    const userText = usePrefix ? prompt.slice(prefix!.length) : prompt;
    const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
    if (systemText) messages.push({ role: 'system', content: systemText });
    messages.push({ role: 'user', content: userText || params?.systemPrompt || ' ' });
    const body: Record<string, unknown> = {
      model,
      messages,
      max_tokens: params?.maxTokens || 4000,
      temperature: params?.temperature ?? 0.7,
      thinking: { type: thinking },
    };
    if (params?.responseFormat === 'json') body.response_format = { type: 'json_object' };

    let response: Response;
    let attempt = 0;
    // GLM flash 并发/高频会 429：指数退避重试（10s/30s/60s）
    for (;;) {
      response = await fetchWithTimeout(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify(body),
      });
      if (response.status !== 429 || attempt >= 3) break;
      attempt++;
      const retryAfterRaw = response.headers.get('retry-after');
      const waitSec = Number(retryAfterRaw);
      const waitMs = Number.isFinite(waitSec) && waitSec > 0 ? waitSec * 1000 : Math.min(60_000, 10_000 * 2 ** (attempt - 1));
      console.warn(`[ZhipuProvider] 429, backing off ${waitMs}ms (attempt ${attempt}/3)`);
      await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
    }
    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`Zhipu API error: ${response.status} ${errText.slice(0, 500)}`);
    }
    const data: any = await response.json();
    const msg = data.choices?.[0]?.message ?? {};
    const u = data.usage ?? {};
    return {
      content: String(msg.content ?? ''),
      reasoning: msg.reasoning_content ? String(msg.reasoning_content) : undefined,
      model: data.model || model,
      usage: {
        inputTokens: Number(u.prompt_tokens ?? 0) || 0,
        outputTokens: Number(u.completion_tokens ?? 0) || 0,
        cacheReadTokens: Number(u.prompt_tokens_details?.cached_tokens ?? 0) || 0,
        reasoningTokens: Number(u.completion_tokens_details?.reasoning_tokens ?? 0) || 0,
      },
    };
  }

  async embed(_text: string): Promise<number[]> {
    throw new Error('ZhipuProvider: embedding 未接入');
  }

  async checkHealth(): Promise<boolean> {
    return !!this.apiKey;
  }

  getAvailableModels(): string[] {
    return [process.env.ZHIPU_MODEL?.trim() || 'glm-5.3-flash'];
  }
}
