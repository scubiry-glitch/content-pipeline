/**
 * MN_STAGED_LLM：staged 全部 LLM 调用改走指定 provider（如 claude-cli），并据此默认开启 Stage 3 预热
 */
import { describe, it, expect, vi } from 'vitest';
import { stagedLlmProviderFromEnv, withProviderOverride } from '../../../src/modules/meeting-notes/runs/staged/stagedLlm.js';
import { stage3WarmupFromEnv } from '../../../src/modules/meeting-notes/runs/staged/prompts/interpret.js';

describe('staged LLM provider 开关', () => {
  it('MN_STAGED_LLM 读取（空 = 不覆盖）', () => {
    expect(stagedLlmProviderFromEnv({} as any)).toBeNull();
    expect(stagedLlmProviderFromEnv({ MN_STAGED_LLM: ' claude-cli ' } as any)).toBe('claude-cli');
  });
  it('withProviderOverride：给每次调用补 provider（调用方已指定的不覆盖）', async () => {
    const inner = { complete: vi.fn(async () => 'a'), completeWithSystem: vi.fn(async () => 'b') };
    const llm = withProviderOverride(inner, 'claude-cli');
    await llm.complete('p', { temperature: 0.2 });
    await llm.completeWithSystem('s', 'u', { cachePrefix: 'u' });
    await llm.completeWithSystem('s', 'u', { provider: 'zhipu' });
    expect(inner.complete.mock.calls[0][1]).toEqual({ temperature: 0.2, provider: 'claude-cli' });
    expect((inner.completeWithSystem.mock.calls[0] as any[])[2]).toEqual({ cachePrefix: 'u', provider: 'claude-cli' });
    expect((inner.completeWithSystem.mock.calls[1] as any[])[2]).toEqual({ provider: 'zhipu' });
    expect(withProviderOverride(inner, null)).toBe(inner);
  });
  it('Stage 3 预热：claude-cli 引擎默认开（缓存可靠），显式 0 可关；其它引擎仍默认关', () => {
    expect(stage3WarmupFromEnv({ MN_STAGED_LLM: 'claude-cli' } as any)).toBe(true);
    expect(stage3WarmupFromEnv({ MN_STAGED_LLM: 'claude-cli', MN_STAGED_STAGE3_WARMUP: '0' } as any)).toBe(false);
    expect(stage3WarmupFromEnv({ MN_STAGED_LLM: 'zhipu' } as any)).toBe(false);
    expect(stage3WarmupFromEnv({ MN_STAGED_STAGE3_WARMUP: '1' } as any)).toBe(true);
  });
});
