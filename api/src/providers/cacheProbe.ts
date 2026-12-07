// prompt cache 探针：判断某个 provider / 网关 / 模型的前缀缓存是否真的可用
//
// 做法：同一 system + 同一共享前缀（带随机 nonce，避免吃到历史缓存），结尾不同，串行发两次；
// 看第 2 次 usage 的缓存读（cacheReadTokens）。调用带 cachePrefix，显式缓存的 provider 会打断点。
// 背景（2026-12-07 实测）：智谱 Anthropic 兼容端点不缓存；智谱原生端点命中不稳定；
// claude CLI 前缀放 system 文件后稳定命中。换网关 / 模型后用 scripts/probe-prompt-cache.ts 复测。

import type { GenerationParams, GenerationResult } from '../types/index.js';

export type ProbeVerdict = 'hit' | 'partial' | 'miss' | 'unreported' | 'error';

export interface ProbeCall { in: number; read: number | undefined; write: number | undefined; out: number; ms: number }

export interface ProbeResult {
  provider: string;
  model: string | null;
  verdict: ProbeVerdict;
  first: ProbeCall | null;
  second: ProbeCall | null;
  error: string | null;
}

interface RouterLike {
  generate(prompt: string, taskType: string, params?: GenerationParams): Promise<GenerationResult>;
}

const SYSTEM = '你是会议记录助手。严格按用户要求的格式回答，不要多余文字。';

export function buildProbePrompts(lines: number, nonce: string): { prefix: string; prompt1: string; prompt2: string } {
  const body = Array.from({ length: lines }, (_, i) => `第${i}行：项目讨论记录，关于华东试点、渠道准备、预算与风险的反复确认。`).join('\n');
  const prefix = `【探针 ${nonce}】\n${body}\n`;
  return { prefix, prompt1: `${prefix}\n任务A：只回复 OK`, prompt2: `${prefix}\n任务B：只回复 YES` };
}

export function classifyProbe(second: ProbeCall, prefixTokens: number): ProbeVerdict {
  if (second.read === undefined) return 'unreported';
  if (second.read >= prefixTokens * 0.5) return 'hit';
  if (second.read > 0) return 'partial';
  return 'miss';
}

export async function probeProvider(
  router: RouterLike,
  provider: string,
  opts: { lines?: number; nonce: string; model?: string },
): Promise<ProbeResult> {
  const { prefix, prompt1, prompt2 } = buildProbePrompts(opts.lines ?? 600, opts.nonce);
  const params: GenerationParams = { provider, systemPrompt: SYSTEM, cachePrefix: prefix, maxTokens: 16, temperature: 0, ...(opts.model ? { model: opts.model } : {}) };
  const call = async (p: string): Promise<{ call: ProbeCall; model: string }> => {
    const t0 = Date.now();
    const r = await router.generate(p, 'expert_library', { ...params });
    const u: any = r.usage ?? {};
    return { model: r.model, call: { in: Number(u.inputTokens ?? 0), read: u.cacheReadTokens, write: u.cacheWriteTokens, out: Number(u.outputTokens ?? 0), ms: Date.now() - t0 } };
  };
  try {
    const a = await call(prompt1);
    const b = await call(prompt2);
    return { provider, model: b.model ?? a.model, verdict: classifyProbe(b.call, a.call.in), first: a.call, second: b.call, error: null };
  } catch (e) {
    return { provider, model: opts.model ?? null, verdict: 'error', first: null, second: null, error: (e as Error).message.slice(0, 200) };
  }
}

const VERDICT_LABEL: Record<ProbeVerdict, string> = {
  hit: '命中（单次探测，稳定性需多次复测）', partial: '部分命中', miss: '未命中', unreported: '不报告缓存字段', error: '调用失败',
};

export function renderProbeReport(results: ProbeResult[], date: string): string {
  const n = (v: number | undefined) => (v === undefined ? '—' : String(v));
  const L = [
    `# prompt cache 探针 · ${date}`,
    '',
    '同一共享前缀（带随机 nonce）、不同结尾，串行发两次；按第 2 次的缓存读判定。',
    '',
    '| provider | 模型 | 判定 | 说明 | 第 1 次 输入 / 缓存写 | 第 2 次 输入 / 缓存读 | 错误 |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const r of results) {
    L.push(`| ${r.provider} | ${r.model ?? '—'} | ${r.verdict} | ${VERDICT_LABEL[r.verdict]} | ${r.first ? `${r.first.in} / ${n(r.first.write)}` : '—'} | ${r.second ? `${r.second.in} / ${n(r.second.read)}` : '—'} | ${r.error ?? ''} |`);
  }
  return L.join('\n') + '\n';
}
