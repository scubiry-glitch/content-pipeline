/**
 * prompt cache 探针：同一共享前缀、不同结尾串行发两次，按第 2 次的缓存读判定
 */
import { describe, it, expect, vi } from 'vitest';
import { classifyProbe, probeProvider, buildProbePrompts, renderProbeReport } from '../../../src/providers/cacheProbe.js';

describe('classifyProbe', () => {
  it('第 2 次缓存读 ≥ 前缀的一半 → hit；>0 → partial；=0 → miss；未报告 → unreported', () => {
    expect(classifyProbe({ in: 10000, read: 9000 } as any, 10000)).toBe('hit');
    expect(classifyProbe({ in: 10000, read: 2000 } as any, 10000)).toBe('partial');
    expect(classifyProbe({ in: 10000, read: 0 } as any, 10000)).toBe('miss');
    expect(classifyProbe({ in: 10000, read: undefined } as any, 10000)).toBe('unreported');
  });
});

describe('probeProvider', () => {
  it('串行两次：同 system、同前缀（cachePrefix）、不同结尾；汇总 usage 与判定', async () => {
    const generate = vi.fn()
      .mockResolvedValueOnce({ content: 'OK', model: 'm', usage: { inputTokens: 8000, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 7900 } })
      .mockResolvedValueOnce({ content: 'YES', model: 'm', usage: { inputTokens: 8000, outputTokens: 2, cacheReadTokens: 7900 } });
    const r = await probeProvider({ generate } as any, 'claude-cli', { lines: 10, nonce: 'n1' });
    const [p1, , o1] = generate.mock.calls[0];
    const [p2, , o2] = generate.mock.calls[1];
    expect(o1.provider).toBe('claude-cli');
    expect(o1.systemPrompt).toBe(o2.systemPrompt);
    expect(o1.cachePrefix).toBe(o2.cachePrefix);
    expect(p1.startsWith(o1.cachePrefix)).toBe(true);
    expect(p1).not.toBe(p2);
    expect(r).toMatchObject({ provider: 'claude-cli', verdict: 'hit', second: { read: 7900 } });
  });
  it('调用报错 → verdict=error，带错误信息', async () => {
    const generate = vi.fn().mockRejectedValue(new Error('401'));
    expect(await probeProvider({ generate } as any, 'x', { lines: 5, nonce: 'n' })).toMatchObject({ verdict: 'error', error: expect.stringMatching(/401/) });
  });
});

describe('buildProbePrompts / renderProbeReport', () => {
  it('前缀含 nonce（每次探测独立，不吃历史缓存）', () => {
    const a = buildProbePrompts(5, 'aaa');
    expect(a.prefix).toContain('aaa');
    expect(a.prompt1.startsWith(a.prefix) && a.prompt2.startsWith(a.prefix)).toBe(true);
  });
  it('报告是 markdown 表格', () => {
    const md = renderProbeReport([{ provider: 'zhipu', model: 'glm', verdict: 'miss', first: { in: 1, read: 0, write: 0, out: 1, ms: 1 }, second: { in: 1, read: 0, write: 0, out: 1, ms: 1 }, error: null }], '2026-12-07');
    expect(md).toMatch(/\| zhipu \| glm \| miss \|/);
  });
});
