/**
 * Stage 3 前缀缓存：Claude（Anthropic Messages 兼容网关）provider
 *  - cachePrefix 命中 user 开头 → 拆成两个 text block，前缀块带 cache_control
 *  - usage：inputTokens 归一为总输入（input + cache_read + cache_creation），另报 cacheRead/WriteTokens
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ClaudeProvider } from '../../../src/providers/claude.js';

function mockFetch(usage: Record<string, number>) {
  const fn = vi.fn(async (_url: string, init: any) => new Response(JSON.stringify({
    content: [{ type: 'text', text: 'ok' }],
    usage,
  }), { status: 200, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('ClaudeProvider · prompt cache', () => {
  it('cachePrefix 匹配：user 拆为 [前缀(cache_control), 余下]', async () => {
    const f = mockFetch({ input_tokens: 10, output_tokens: 5 });
    const p = new ClaudeProvider('k', 'https://gw.example');
    await p.generate('PREFIX-PART\n## 本路任务：people', { systemPrompt: 'SYS', model: 'glm-x', cachePrefix: 'PREFIX-PART' });
    const body = JSON.parse(f.mock.calls[0][1].body);
    expect(body.messages[0].content).toEqual([
      { type: 'text', text: 'PREFIX-PART', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: '\n## 本路任务：people' },
    ]);
    expect(body.system).toBe('SYS');
  });

  it('cachePrefix 不匹配或缺省：user 仍是纯字符串', async () => {
    const f = mockFetch({ input_tokens: 10, output_tokens: 5 });
    const p = new ClaudeProvider('k', 'https://gw.example');
    await p.generate('hello', { cachePrefix: 'nope' });
    await p.generate('hello', {});
    for (const c of f.mock.calls) expect(JSON.parse(c[1].body).messages[0].content).toBe('hello');
  });

  it('usage：输入 token 归一为总量，并返回缓存读/写', async () => {
    mockFetch({ input_tokens: 100, output_tokens: 7, cache_read_input_tokens: 900, cache_creation_input_tokens: 50 });
    const p = new ClaudeProvider('k', 'https://gw.example');
    const r = await p.generate('hi', {});
    expect(r.usage).toMatchObject({ inputTokens: 1050, outputTokens: 7, cacheReadTokens: 900, cacheWriteTokens: 50 });
  });
});
