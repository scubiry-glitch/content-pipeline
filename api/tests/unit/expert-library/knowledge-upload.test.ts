// knowledge-upload 单元测试：验证专家知识材料文件上传与同步入工作区知识库（assets）。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  syncTextToKnowledgeBase,
  uploadExpertKnowledgeFile,
} from '../../../src/modules/expert-library/knowledgeUpload.js';
import type { ExpertLibraryDeps } from '../../../src/modules/expert-library/types.js';

const WS_ID = '95672cbf-88bb-4593-a787-264b898c762f';
const EXPERT_ID = 'E07-li-yingxin';

const addKnowledgeSourceMock = vi.fn();
vi.mock('../../../src/modules/expert-library/knowledgeService.js', () => ({
  addKnowledgeSource: (...args: unknown[]) => addKnowledgeSourceMock(...args),
}));

vi.mock('../../../src/modules/content-library/index.js', () => ({
  documentFormat: (filename: string) => (filename.endsWith('.pdf') ? 'pdf' : null),
  extractDocument: vi.fn().mockResolvedValue({
    text: '这是一份提取出的 PDF 专家访谈正文，包含完整的方法论与判断依据。',
    points: [{ unit: 'page', index: 1, text: '第一页内容' }],
    signalTier: 'high',
  }),
  findDocument: vi.fn().mockResolvedValue(null),
  storeDocument: vi.fn().mockResolvedValue({ id: 'asset_pdf_01' }),
}));

vi.mock('../../../src/kernel/workspace/index.js', () => ({
  withWorkspaceTx: async (_wsId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}),
}));

describe('uploadExpertKnowledgeFile & syncTextToKnowledgeBase', () => {
  const dbQuery = vi.fn();
  const deps = {
    db: { query: dbQuery },
    llm: { complete: vi.fn(), completeWithSystem: vi.fn() },
  } as unknown as ExpertLibraryDeps;

  beforeEach(() => {
    vi.clearAllMocks();
    dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM expert_profiles/i.test(sql)) {
        return { rows: [{ name: '黎颖欣', workspace_id: WS_ID }] };
      }
      return { rows: [] };
    });
    addKnowledgeSourceMock.mockResolvedValue({
      id: 'ks-new-1',
      summary: '自动生成的材料摘要',
      key_insights: ['洞察1'],
    });
  });

  it('上传 .md 文件并开启 syncToKb 时，同时写入 assets 与 expert_knowledge_sources（含 metadata.asset_id）', async () => {
    const res = await uploadExpertKnowledgeFile(
      {
        expertId: EXPERT_ID,
        buffer: Buffer.from('# 渠道复盘\n\n重点关注终端动销和毛利结构，避免盲目补贴换规模。', 'utf8'),
        filename: 'channel-review.md',
        mimetype: 'text/markdown',
        sourceType: 'publication',
        syncToKb: true,
        workspaceId: WS_ID,
      },
      deps,
    );

    expect(res.id).toBe('ks-new-1');
    expect(res.title).toBe('channel-review');
    expect(res.synced_to_kb).toBe(true);
    expect(res.asset_id).toMatch(/^asset_/);

    const insertAssetCall = dbQuery.mock.calls.find(([sql]) => /INSERT INTO assets/i.test(String(sql)));
    expect(insertAssetCall).toBeDefined();

    expect(addKnowledgeSourceMock).toHaveBeenCalledWith(
      EXPERT_ID,
      expect.objectContaining({
        title: 'channel-review',
        original_file_url: `/assets/${res.asset_id}`,
        metadata: expect.objectContaining({
          asset_id: res.asset_id,
          filename: 'channel-review.md',
          synced_to_kb: true,
        }),
      }),
      deps,
    );
  });

  it('上传 PDF 并开启 syncToKb 时，走 content-library 提取并落库', async () => {
    const res = await uploadExpertKnowledgeFile(
      {
        expertId: EXPERT_ID,
        buffer: Buffer.from('%PDF-1.4 mock'),
        filename: 'interview.pdf',
        mimetype: 'application/pdf',
        title: '黎颖欣深度访谈',
        sourceType: 'interview',
        syncToKb: true,
        workspaceId: WS_ID,
      },
      deps,
    );

    expect(res.synced_to_kb).toBe(true);
    expect(res.asset_id).toBe('asset_pdf_01');
    expect(res.title).toBe('黎颖欣深度访谈');
  });

  it('不支持的文件后缀抛出 422 错误', async () => {
    await expect(
      uploadExpertKnowledgeFile(
        {
          expertId: EXPERT_ID,
          buffer: Buffer.from('binary'),
          filename: 'malware.exe',
          mimetype: 'application/octet-stream',
          syncToKb: true,
          workspaceId: WS_ID,
        },
        deps,
      ),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it('syncTextToKnowledgeBase 在有 workspaceId 时插入 assets 并返回 asset_id', async () => {
    const assetId = await syncTextToKnowledgeBase(deps, {
      expertId: EXPERT_ID,
      expertName: '黎颖欣',
      workspaceId: WS_ID,
      title: '手工粘贴的会议纪要',
      content: '会议讨论了 Q4 增长策略与线下渠道结构调整。',
      sourceType: 'meeting_minutes',
    });

    expect(assetId).toMatch(/^asset_/);
    expect(dbQuery).toHaveBeenCalledWith(
      expect.stringMatching(/INSERT INTO assets/i),
      expect.arrayContaining([assetId, WS_ID, '手工粘贴的会议纪要']),
    );
  });
});
