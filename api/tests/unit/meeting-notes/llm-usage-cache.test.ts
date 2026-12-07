/**
 * pipeline LLM adapter：缓存 token 记账（cacheRead / cacheWrite），cachePrefix 透传给 router
 */
import { describe, it, expect, vi } from 'vitest';

const generate = vi.fn();
vi.mock('../../../src/providers/index.js', () => ({ getLLMRouter: () => ({ generate }) }));

import { createPipelineLLMAdapter, llmUsageStorage, type LLMUsageCounter } from '../../../src/modules/meeting-notes/adapters/pipeline.js';

describe('pipeline LLM adapter · prompt cache usage', () => {
  it('累加 cacheRead / cacheWrite，并把 cachePrefix 传给 router', async () => {
    generate.mockResolvedValueOnce({ content: 'a', model: 'm', usage: { inputTokens: 1000, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 800 } });
    generate.mockResolvedValueOnce({ content: 'b', model: 'm', usage: { inputTokens: 1000, outputTokens: 10, cacheReadTokens: 800 } });
    generate.mockResolvedValueOnce({ content: 'c', model: 'm', usage: { inputTokens: 5, outputTokens: 1 } });
    const counter: LLMUsageCounter = { input: 0, output: 0, calls: 0 };
    const llm = createPipelineLLMAdapter();
    await llmUsageStorage.run(counter, async () => {
      await llm.completeWithSystem('S', 'P rest', { cachePrefix: 'P' });
      await llm.completeWithSystem('S', 'P rest', { cachePrefix: 'P' });
      await llm.complete('x');
    });
    expect(counter).toMatchObject({ input: 2005, output: 21, calls: 3, cacheRead: 800, cacheWrite: 800 });
    expect(generate.mock.calls[0][2]).toMatchObject({ systemPrompt: 'S', cachePrefix: 'P' });
    expect(generate.mock.calls[2][2]?.cachePrefix).toBeUndefined();
  });
});
