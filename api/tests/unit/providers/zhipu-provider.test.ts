/**
 * 智谱原生端点（OpenAI 兼容 /api/paas/v4）provider：隐式前缀缓存 + thinking 开关
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ZhipuProvider, zhipuKeyFromEnv } from '../../../src/providers/zhipu.js';

function mockFetch(json: any) {
  const fn = vi.fn(async (_url: string, _init: any) => new Response(JSON.stringify(json), { status: 200, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}
const OK = {
  model: 'glm-5.3-flash',
  choices: [{ message: { content: '{"a":1}', reasoning_content: '想一想' } }],
  usage: { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 900 }, completion_tokens_details: { reasoning_tokens: 30 } },
};

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('ZhipuProvider', () => {
  it('请求 /chat/completions：system + user，json → response_format，默认关闭 thinking', async () => {
    const f = mockFetch(OK);
    const p = new ZhipuProvider('k', 'https://open.bigmodel.cn/api/paas/v4/');
    const r = await p.generate('U', { systemPrompt: 'S', responseFormat: 'json', maxTokens: 100, temperature: 0.2 });
    expect(f.mock.calls[0][0]).toBe('https://open.bigmodel.cn/api/paas/v4/chat/completions');
    const body = JSON.parse(f.mock.calls[0][1].body);
    expect(body.messages).toEqual([{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }]);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.max_tokens).toBe(100);
    expect(new Headers(f.mock.calls[0][1].headers).get('authorization')).toBe('Bearer k');
    expect(r.content).toBe('{"a":1}');
    expect(r.reasoning).toBe('想一想');
    expect(r.usage).toMatchObject({ inputTokens: 1000, outputTokens: 50, cacheReadTokens: 900, reasoningTokens: 30 });
  });

  it('ZHIPU_THINKING=enabled（每次调用时读取）→ thinking enabled', async () => {
    const f = mockFetch(OK);
    const p = new ZhipuProvider('k');
    vi.stubEnv('ZHIPU_THINKING', 'enabled');
    await p.generate('U', {});
    expect(JSON.parse(f.mock.calls[0][1].body).thinking).toEqual({ type: 'enabled' });
  });

  it('模型：params.model 为 glm 才用，否则 ZHIPU_MODEL / 默认', async () => {
    const f = mockFetch(OK);
    const p = new ZhipuProvider('k');
    vi.stubEnv('ZHIPU_MODEL', 'glm-z');
    await p.generate('U', { model: 'deepseek-v3' });
    await p.generate('U', { model: 'glm-5.3-flash' });
    expect(JSON.parse(f.mock.calls[0][1].body).model).toBe('glm-z');
    expect(JSON.parse(f.mock.calls[1][1].body).model).toBe('glm-5.3-flash');
  });

  it('key：ZHIPU_API_KEY 优先；否则 ANTHROPIC_BASE_URL 指向 bigmodel.cn 时复用 ANTHROPIC_AUTH_TOKEN', () => {
    expect(zhipuKeyFromEnv({ ZHIPU_API_KEY: 'z', ANTHROPIC_AUTH_TOKEN: 'a', ANTHROPIC_BASE_URL: 'https://open.bigmodel.cn/api/anthropic' } as any)).toBe('z');
    expect(zhipuKeyFromEnv({ ANTHROPIC_AUTH_TOKEN: 'a', ANTHROPIC_BASE_URL: 'https://open.bigmodel.cn/api/anthropic' } as any)).toBe('a');
    expect(zhipuKeyFromEnv({ ANTHROPIC_AUTH_TOKEN: 'a', ANTHROPIC_BASE_URL: 'https://api.anthropic.com' } as any)).toBe('');
  });
});

describe('ZhipuProvider · cachePrefix 移入 system 消息（官方建议：长文档放 system）', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it('prompt 以 cachePrefix 开头：system = systemPrompt + 前缀，user = 余下部分', async () => {
    const f = mockFetch(OK);
    await new ZhipuProvider('k').generate('PREFIX\n## 本路任务：people', { systemPrompt: 'S', cachePrefix: 'PREFIX' });
    expect(JSON.parse(f.mock.calls[0][1].body).messages).toEqual([
      { role: 'system', content: 'S\n\nPREFIX' },
      { role: 'user', content: '\n## 本路任务：people' },
    ]);
  });
});
