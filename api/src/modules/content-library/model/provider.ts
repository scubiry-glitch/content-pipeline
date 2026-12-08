// All production content-library text generation uses the registered content_library route.
import { getLLMRouter } from '../../../providers/index.js';
import type { LLMAdapter, LLMOptions } from '../types.js';

function params(options?: LLMOptions, systemPrompt?: string) {
  return {
    ...(options?.allowFallback === false ? { allowFallback: false } : {}),
    temperature: options?.temperature,
    maxTokens: options?.maxTokens,
    model: options?.model,
    ...(options?.responseFormat ? { responseFormat: options.responseFormat } : {}),
    ...(systemPrompt ? { systemPrompt } : {}),
  };
}

/** Budgeted calls may use a different primary if workspace-independent router configuration changes. */
export function contentModelRouteIdentity() {
  const router = getLLMRouter();
  const rule = router.getRoutingRules().find(entry => entry.taskType === 'content_library');
  const available = router.getAvailableProviders();
  const routed = [rule?.preferredProvider, rule?.fallbackProvider].find(name => name && available.includes(name));
  if (!routed) return [available[0], null];
  return [routed, router.getModelConfigs()[routed]?.[rule?.priority ?? 'quality']];
}

export const routerLlm: LLMAdapter = {
  async complete(prompt, options) {
    return (await getLLMRouter().generate(prompt, 'content_library', params(options))).content;
  },
  async completeWithSystem(systemPrompt, userPrompt, options) {
    return (await getLLMRouter().generate(userPrompt, 'content_library', params(options, systemPrompt))).content;
  },
};
