// staged 的 LLM 引擎开关：MN_STAGED_LLM=<provider>（如 claude-cli / zhipu）让 staged 的所有 LLM 调用
// 走指定 provider（LLMRouter 的 per-call provider 覆盖）。未设置 = 走路由表，行为不变。

import type { LLMAdapter, LLMOptions } from '../../types.js';

export function stagedLlmProviderFromEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = String(env.MN_STAGED_LLM ?? '').trim();
  return v || null;
}

/** 包一层：每次调用补上 provider（调用方已指定 provider 的不动） */
export function withProviderOverride(llm: LLMAdapter, provider: string | null): LLMAdapter {
  if (!provider) return llm;
  const add = (o?: LLMOptions): LLMOptions => (o?.provider ? o : { ...(o ?? {}), provider });
  return {
    complete: (p, o) => llm.complete(p, add(o)),
    completeWithSystem: (s, u, o) => llm.completeWithSystem(s, u, add(o)),
  };
}
