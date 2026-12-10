// question-dedupe/llm.ts — 智谱 anthropic 兼容网关直连客户端（open questions 语义去重用）
//
// 2026-12-10 起 claude CLI 对该网关报 unrecognized_model(404)，改走 /v1/messages 直连；
// 直连还能拿到精确 usage（token 数），供试跑成本报告。
// 只依赖全局 fetch，不 import 模块内部代码。

export interface LlmConfig {
  baseUrl: string;
  token: string;
  model: string;
  timeoutMs: number;
  maxRetries: number;
  thinkingDisabled: boolean;
}

export function llmConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LlmConfig {
  const baseUrl = env.ANTHROPIC_BASE_URL || 'https://open.bigmodel.cn/api/anthropic';
  const token = env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || '';
  if (!token) throw new Error('缺少 ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY（api/.env）');
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    token,
    model: env.ANTHROPIC_MODEL || 'glm-5.3-flash',
    timeoutMs: Number(env.QUESTION_DEDUPE_LLM_TIMEOUT_MS || 300_000),
    maxRetries: Number(env.QUESTION_DEDUPE_LLM_RETRIES || 3),
    // glm-5.3-flash 思考块会先于 text 输出并可能耗尽 max_tokens；结构化裁簇任务默认关闭（实测 2.7s、格式更稳）
    thinkingDisabled: env.QUESTION_DEDUPE_LLM_THINKING !== 'on',
  };
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface LlmResult {
  text: string;
  usage: LlmUsage;
  model: string;
  durationMs: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 从模型输出里抠出 JSON 对象（容忍 ```json 围栏 / 前后废话）。失败返回 null。 */
export function extractJson(raw: string): unknown | null {
  if (!raw) return null;
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : raw;
  const start = body.indexOf('{');
  if (start < 0) return null;
  // 从最后一个 } 往前找，尽量取完整对象
  const end = body.lastIndexOf('}');
  if (end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

interface GatewayMessage {
  role: 'user';
  content: string;
}

/** 调一次 /v1/messages；429/5xx 指数退避重试。文本块拼接返回。 */
export async function callLlm(
  cfg: LlmConfig,
  opts: { system: string; user: string; maxTokens?: number },
): Promise<LlmResult> {
  const messages: GatewayMessage[] = [{ role: 'user', content: opts.user }];
  const started = Date.now();
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt <= cfg.maxRetries; attempt++) {
    if (attempt > 0) await sleep(2_000 * 2 ** (attempt - 1));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
    try {
      const res = await fetch(`${cfg.baseUrl}/v1/messages`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': cfg.token,
          authorization: `Bearer ${cfg.token}`,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: cfg.model,
          max_tokens: opts.maxTokens ?? 8_000,
          system: opts.system,
          messages,
          ...(cfg.thinkingDisabled ? { thinking: { type: 'disabled' } } : {}),
        }),
      });
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const data = (await res.json()) as {
        content?: Array<{ type: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
        model?: string;
      };
      const text = (data.content ?? [])
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text as string)
        .join('');
      if (!text) throw new Error('响应无 text 内容块');
      return {
        text,
        usage: {
          inputTokens: data.usage?.input_tokens ?? 0,
          outputTokens: data.usage?.output_tokens ?? 0,
        },
        model: data.model ?? cfg.model,
        durationMs: Date.now() - started,
      };
    } catch (e: unknown) {
      lastErr = e instanceof Error ? e : new Error(String(e));
      if (lastErr.message.startsWith('HTTP 4')) throw lastErr; // 4xx（非429）不重试
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr ?? new Error('LLM 调用失败');
}
