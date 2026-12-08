/**
 * CEO 房间生成项：推理模型会把 max_tokens 全部耗在 thinking 上、text 为空（2026-12-08 实测 glm-5.3-flash
 * 8000 token 全是 thinking）。CEO 适配器默认关闭 thinking；CEO_LLM_THINKING=on 可恢复。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createServiceLLMCeoAdapter } from '../../../src/modules/ceo/adapters/llm.js';

function handle() {
  const generateWithClaude = vi.fn(async () => ({ content: '{"ok":true}', model: 'm' }));
  return {
    generateWithClaude,
    h: {
      hasAvailable: () => true,
      available: () => ({ claude: true, kimi: false, openai: false }),
      generateWithClaude,
    },
  };
}

afterEach(() => { delete process.env.CEO_LLM_THINKING; });

describe('createServiceLLMCeoAdapter thinking', () => {
  it('默认传 disableThinking: true', async () => {
    const { h, generateWithClaude } = handle();
    await createServiceLLMCeoAdapter(h as any).invoke({ system: 's', prompt: 'p', responseFormat: 'json' } as any);
    expect(generateWithClaude).toHaveBeenCalledWith('p', expect.objectContaining({ disableThinking: true }));
  });

  it('CEO_LLM_THINKING=on 时不关闭', async () => {
    process.env.CEO_LLM_THINKING = 'on';
    const { h, generateWithClaude } = handle();
    await createServiceLLMCeoAdapter(h as any).invoke({ system: 's', prompt: 'p' } as any);
    expect(generateWithClaude).toHaveBeenCalledWith('p', expect.objectContaining({ disableThinking: false }));
  });
});
