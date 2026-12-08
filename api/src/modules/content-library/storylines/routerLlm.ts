// storylines/routerLlm.ts — 默认 LLM 适配器：走 initLLMRouter 注册的 LLMRouter（task: content_library），
// 与 adapters/pipeline.ts 同一路由。knowledgeRoutes 测试时可注入假实现。
import { getLLMRouter } from '../../../providers/index.js';
import type { LLMAdapter, LLMOptions } from '../types.js';

function params(options?: LLMOptions, systemPrompt?: string) {
  return {
    temperature: options?.temperature,
    maxTokens: options?.maxTokens,
    model: options?.model,
    ...(options?.responseFormat ? { responseFormat: options.responseFormat } : {}),
    ...(systemPrompt ? { systemPrompt } : {}),
  };
}

export const routerLlm: LLMAdapter = {
  async complete(prompt, options) {
    return (await getLLMRouter().generate(prompt, 'content_library', params(options))).content;
  },
  async completeWithSystem(systemPrompt, userPrompt, options) {
    return (await getLLMRouter().generate(userPrompt, 'content_library', params(options, systemPrompt))).content;
  },
};
