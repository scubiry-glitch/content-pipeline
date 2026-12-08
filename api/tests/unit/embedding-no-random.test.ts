// 向量服务不可用时不得写入随机向量（ADR-006 吸收计划 A0.0）
// 背景：没有 OPENAI_API_KEY 时 generateEmbedding 曾返回随机向量并照常写库，
// assets / rss_items / expert_knowledge_sources 的向量列因此全是噪声。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('generateEmbedding 没有可用服务时', () => {
  const saved = process.env.OPENAI_API_KEY;
  beforeEach(() => { delete process.env.OPENAI_API_KEY; vi.resetModules(); });
  afterEach(() => { if (saved === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = saved; });

  it('抛错，而不是返回随机向量', async () => {
    const { generateEmbedding } = await import('../../src/services/llm.js');
    await expect(generateEmbedding('hello')).rejects.toThrow(/embedding/i);
  });
});

describe('内容库 embedding 适配器', () => {
  it('底层抛错时退回零向量（与未配置时一致），不把错误抛给检索', async () => {
    const { createContentLibraryPipelineDeps } = await import('../../src/modules/content-library/adapters/pipeline.js');
    const deps = createContentLibraryPipelineDeps(async () => ({ rows: [] }), undefined, async () => { throw new Error('embedding unavailable'); });
    const v = await deps.embedding.embed('x');
    expect(v).toHaveLength(768);
    expect(v.every((n) => n === 0)).toBe(true);
    const batch = await deps.embedding.embedBatch(['a', 'b']);
    expect(batch).toHaveLength(2);
    expect(batch.every((row) => row.length === 768 && row.every((n) => n === 0))).toBe(true);
  });
});

describe('AssetService.upload 在向量不可用时', () => {
  beforeEach(() => { vi.resetModules(); });

  it('向量列写 NULL，不写随机数', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    vi.doMock('../../src/db/connection.js', () => ({ query }));
    vi.doMock('../../src/services/llm.js', () => ({
      generate: vi.fn().mockResolvedValue({ content: '[]' }),
      generateEmbedding: vi.fn().mockRejectedValue(new Error('embedding unavailable')),
    }));
    const { AssetService } = await import('../../src/services/asset.js');
    await new AssetService().upload({
      title: 't', filename: 'a.txt', mimetype: 'text/plain', buffer: Buffer.from('hello world'),
      tags: [], workspaceId: '00000000-0000-0000-0000-000000000001',
    } as any);
    const insert = query.mock.calls.find(([sql]) => /INSERT INTO assets/.test(String(sql)));
    expect(insert).toBeTruthy();
    expect(insert![1][9]).toBeNull();
  });
});
