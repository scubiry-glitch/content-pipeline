// api/src/modules/meeting-notes/l3/personLlmStreamRunner.ts
// 人物画像 LLM 流式执行器：主通道优先，未吐字前遇 429/529/5xx 自动降级到独立备用通道。

import type { PersonLlmFallbackChannel } from '../../../config/personLlmFallbacks.js';
import type { GenerationParams, GenerationResult } from '../../../types/index.js';

export interface StreamEventChunk {
  type: string;
  delta?: string;
  model?: string;
}

export interface StreamableProvider {
  streamGenerate?: (prompt: string, params?: GenerationParams) => AsyncGenerator<StreamEventChunk>;
}

export interface ProfileLlmRouterLike {
  generate: (prompt: string, taskType?: string, params?: GenerationParams) => Promise<GenerationResult>;
  getProvider?: (name: string) => unknown;
}

export interface FallbackNotice {
  from: string;
  to: string;
  label: string;
  model: string;
  reason: string;
}

export interface RunProfileLlmOptions {
  llmRouter: ProfileLlmRouterLike;
  fallbacks: PersonLlmFallbackChannel[];
  userPrompt: string;
  systemPrompt: string;
  temperature: number;
  maxTokens: number;
  isAborted?: () => boolean;
  onDelta?: (delta: string) => void;
  onFallback?: (info: FallbackNotice) => void;
}

export interface RunProfileLlmResult {
  content: string;
  model: string;
  usage: unknown;
  provider: string;
}

function summarizeError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/429|rate_limit|1302/i.test(msg)) return '429 速率限制';
  if (/529|overloaded/i.test(msg)) return '529 服务过载';
  if (/50[0234]|timeout|ECONN|fetch failed/i.test(msg)) return '上游暂不可达';
  return msg.slice(0, 120);
}

/** 面向 OpenAI 兼容 SSE 端点（Bella / DeepSeek 官方）的流式生成器 */
export async function* streamOpenAiCompatChannel(
  channel: PersonLlmFallbackChannel,
  userPrompt: string,
  systemPrompt: string,
  opts: { temperature: number; maxTokens: number },
): AsyncGenerator<StreamEventChunk> {
  const body: Record<string, unknown> = {
    model: channel.model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: opts.temperature,
    max_tokens: opts.maxTokens,
    stream: true,
  };
  if (channel.disableThinking) {
    body.thinking = { type: 'disabled' };
  }

  const res = await fetch(channel.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${channel.apiKey}`,
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => '');
    throw new Error(`${channel.label} stream error: ${res.status} ${errText.slice(0, 400)}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let modelSeen = channel.model;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const data = trimmed.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(data) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (typeof parsed.model === 'string' && parsed.model) {
          modelSeen = parsed.model;
        }
        const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
        const first = choices[0] && typeof choices[0] === 'object'
          ? (choices[0] as Record<string, unknown>)
          : null;
        const deltaObj = first?.delta && typeof first.delta === 'object'
          ? (first.delta as Record<string, unknown>)
          : null;
        if (typeof deltaObj?.content === 'string' && deltaObj.content) {
          yield { type: 'content', delta: deltaObj.content };
        }
      }
    }
    yield { type: 'done', model: modelSeen };
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}

export async function runPersonProfileWithFallback(
  opts: RunProfileLlmOptions,
): Promise<RunProfileLlmResult> {
  const {
    llmRouter,
    fallbacks,
    userPrompt,
    systemPrompt,
    temperature,
    maxTokens,
    isAborted,
    onDelta,
    onFallback,
  } = opts;

  let fullContent = '';
  let model = 'claude';
  let usage: unknown = null;
  let lastError: unknown = null;

  // 1) 主通道：优先走已注册 claude 的流式接口，否则回退 llmRouter.generate
  try {
    const claude = typeof llmRouter.getProvider === 'function'
      ? (llmRouter.getProvider('claude') as StreamableProvider | undefined)
      : undefined;

    if (claude && typeof claude.streamGenerate === 'function') {
      for await (const chunk of claude.streamGenerate(userPrompt, {
        systemPrompt,
        temperature,
        maxTokens,
      })) {
        if (isAborted?.()) break;
        if (chunk.type === 'content' && chunk.delta) {
          fullContent += chunk.delta;
          onDelta?.(chunk.delta);
        } else if (chunk.type === 'done' && chunk.model) {
          model = chunk.model;
        }
      }
      return { content: fullContent, model, usage, provider: 'claude' };
    }

    const res = await llmRouter.generate(userPrompt, 'analysis', {
      systemPrompt,
      temperature,
      maxTokens,
    });
    fullContent = res.content;
    model = res.model;
    usage = res.usage ?? null;
    if (!isAborted?.() && fullContent) onDelta?.(fullContent);
    return { content: fullContent, model, usage, provider: 'claude' };
  } catch (err) {
    lastError = err;
    // 若主通道已经开始吐出正文，不再拼接第二个模型的输出
    if (fullContent.length > 0 || isAborted?.()) throw err;
  }

  // 2) 主通道未吐字即失败（常见 429 速率限制 / 529 过载）→ 依次切独立备用通道
  let prevSource = 'claude';
  for (const ch of fallbacks) {
    if (isAborted?.()) break;
    onFallback?.({
      from: prevSource,
      to: ch.id,
      label: ch.label,
      model: ch.model,
      reason: summarizeError(lastError),
    });
    let fbContent = '';
    let fbModel = ch.model;
    try {
      for await (const chunk of streamOpenAiCompatChannel(ch, userPrompt, systemPrompt, {
        temperature,
        maxTokens,
      })) {
        if (isAborted?.()) break;
        if (chunk.type === 'content' && chunk.delta) {
          fbContent += chunk.delta;
          onDelta?.(chunk.delta);
        } else if (chunk.type === 'done' && chunk.model) {
          fbModel = chunk.model;
        }
      }
      return { content: fbContent, model: fbModel, usage: null, provider: ch.id };
    } catch (err) {
      lastError = err;
      prevSource = ch.id;
      if (fbContent.length > 0 || isAborted?.()) throw err;
    }
  }

  throw lastError;
}
