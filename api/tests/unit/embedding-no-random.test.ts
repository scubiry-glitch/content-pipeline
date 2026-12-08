// ADR-006 A0.0: 不可用的向量不能进入存储或参与排序。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const workspaceId = '00000000-0000-0000-0000-000000000001';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock('openai');
  vi.doUnmock('../../src/services/llm.js');
  vi.doUnmock('../../src/db/connection.js');
  vi.resetModules();
});

describe('生成资产向量', () => {
  it('没有 key 时报告 embedding 不可用', async () => {
    vi.stubEnv('OPENAI_API_KEY', '');
    const { generateEmbedding } = await import('../../src/services/llm.js');
    await expect(generateEmbedding('hello')).rejects.toThrow(/embedding/i);
  });

  it('请求与资产列匹配的 1536 维，保留真实结果并传播服务失败', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-only');
    const vector = Array(1536).fill(0);
    vector[0] = 1;
    const create = vi.fn().mockResolvedValueOnce({ data: [{ embedding: vector }] })
      .mockRejectedValueOnce(new Error('provider offline'))
      .mockResolvedValueOnce({ data: [{ embedding: [1, 2] }] });
    vi.doMock('openai', () => ({ default: class { embeddings = { create }; } }));
    const { generateEmbedding } = await import('../../src/services/llm.js');
    await expect(generateEmbedding('x')).resolves.toEqual(vector);
    expect(create).toHaveBeenCalledWith({ model: 'text-embedding-3-large', dimensions: 1536, input: 'x' });
    await expect(generateEmbedding('x')).rejects.toThrow('provider offline');
    await expect(generateEmbedding('x')).rejects.toThrow(/embedding/i);
  });
});

describe('内容库按用途处理不可用向量', () => {
  it.each(['未配置', '服务失败'])('%s 时混合检索继续查关键词，意图书写 NULL', async mode => {
    const { createContentLibraryPipelineDeps } = await import('../../src/modules/content-library/adapters/pipeline.js');
    const { createContentLibraryEngine } = await import('../../src/modules/content-library/index.js');
    const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [] }));
    const embed = mode === '未配置' ? undefined : vi.fn().mockRejectedValue(new Error('offline'));
    const deps = createContentLibraryPipelineDeps(query, undefined, embed, null);
    const engine = createContentLibraryEngine(deps);
    await engine.search({ query: '预算', mode: 'hybrid' });
    expect(query.mock.calls.some(([sql]) => sql.includes('to_tsquery'))).toBe(true);
    expect(query.mock.calls.some(([sql]) => sql.includes('<=>'))).toBe(false);
    await engine.setTaskPurpose({ taskId: 't', purposeText: '预算' });
    const insert = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO task_purpose_docs'));
    expect(insert?.[1]?.[3]).toBeNull();
  });
});

describe('素材上传和检索', () => {
  const query = vi.fn();
  const generateEmbedding = vi.fn();
  beforeEach(() => {
    query.mockReset().mockResolvedValue({ rows: [] });
    generateEmbedding.mockReset().mockRejectedValue(new Error('embedding unavailable'));
    vi.doMock('../../src/db/connection.js', () => ({ query }));
    vi.doMock('../../src/services/llm.js', () => ({ generate: vi.fn(), generateEmbedding }));
  });

  it.each([workspaceId, undefined])('普通上传在 %s 写 SQL NULL', async workspaceId => {
    const { AssetService } = await import('../../src/services/asset.js');
    await new AssetService().upload({ title: 't', filename: 'a.txt', mimetype: 'text/plain',
      buffer: Buffer.from('hello world'), tags: ['测试'], workspaceId });
    const insert = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO assets'));
    expect(insert?.[1][9]).toBeNull();
  });

  it('有向量时保留语义检索', async () => {
    generateEmbedding.mockResolvedValueOnce([1, 0]);
    const { AssetService } = await import('../../src/services/asset.js');
    await new AssetService().search({ query: '预算', limit: 5, offset: 0, workspaceId });
    expect(query.mock.calls[0][0]).toContain('<=>');
    expect(query.mock.calls[0][1]).toContain('[1,0]');
  });

  it('缺向量时列表和计数都按输入文字、工作区、可见性与标签筛选', async () => {
    const { AssetService } = await import('../../src/services/asset.js');
    await new AssetService().search({ query: '预算%', tags: ['计划'], limit: 5, offset: 1, workspaceId });
    expect(query).toHaveBeenCalledTimes(2);
    for (const [sql, params] of query.mock.calls) {
      expect(sql).toMatch(/title/i);
      expect(sql).toMatch(/content/i);
      expect(sql).toContain('workspace_id');
      expect(sql).toContain('is_hidden');
      expect(sql).toContain('is_deleted');
      expect(sql).not.toContain('<=>');
      expect(params).toEqual(expect.arrayContaining(['预算%', workspaceId, '计划']));
    }
  });
});

it('RSS 正常采集，向量服务未接入时不写占位数字', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  vi.doMock('../../src/db/connection.js', () => ({ query }));
  const { default: Parser } = await import('rss-parser');
  const parse = vi.spyOn(Parser.prototype, 'parseURL').mockResolvedValue({
    items: [{ title: '测试', link: 'https://example.org/test', content: '只有正文。'.repeat(12) }],
  });
  try {
    const { collectSingleFeed } = await import('../../src/services/rssCollector.js');
    const result = await collectSingleFeed({ id: 'test', name: 'test', url: 'https://example.org',
      priority: 'P1', fetchInterval: 60, status: 'active', keywords: [], language: 'zh' },
    { hotKeywords: [], excludeKeywords: [], minContentLength: 0, maxContentLength: 1000 });
    expect(result.imported).toBe(1);
    const insert = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO rss_items'));
    expect(insert?.[1][15]).toBeNull();
  } finally {
    parse.mockRestore();
  }
});
