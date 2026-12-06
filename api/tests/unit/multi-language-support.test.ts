import { beforeEach, describe, expect, it, vi } from 'vitest';
import { query } from '../../src/db/connection.js';
import { TranslationService } from '../../src/services/i18nService.js';
import { translateRSSItem } from '../../src/services/translation.js';

const complete = vi.hoisted(() => vi.fn());

vi.mock('../../src/db/connection.js', () => ({ query: vi.fn() }));
vi.mock('../../src/providers/index.js', () => ({
  getLLMRouter: () => ({ complete }),
}));

const mockQuery = vi.mocked(query);

function queryResult(...rows: Record<string, unknown>[]): Awaited<ReturnType<typeof query>> {
  return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('TranslationService', () => {
  const service = new TranslationService();
  const content = 'Apple announces a new AI chip';

  it('sends the source text and languages to the LLM on a memory miss', async () => {
    mockQuery.mockResolvedValueOnce(queryResult());
    complete.mockResolvedValueOnce({ content: '苹果发布新款 AI 芯片' });

    await expect(service.machineTranslate(content, 'en', 'zh')).resolves.toEqual({
      translatedContent: '苹果发布新款 AI 芯片',
      provider: 'ai',
      usedMemory: false,
    });
    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining('is_approved = true'),
      ['en', 'zh', content],
    );
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({
      messages: [{ role: 'user', content: expect.stringContaining('从en翻译成zh') }],
    }));
    expect(complete.mock.calls[0][0].messages[0].content).toContain(content);
  });

  it('reuses approved translation memory and records its use', async () => {
    mockQuery
      .mockResolvedValueOnce(queryResult({ target_text: '苹果发布新款 AI 芯片', similarity_score: 1 }))
      .mockResolvedValueOnce(queryResult());

    await expect(service.machineTranslate(content, 'en', 'zh')).resolves.toEqual({
      translatedContent: '苹果发布新款 AI 芯片',
      provider: 'memory',
      confidence: 1,
      usedMemory: true,
    });
    expect(mockQuery).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('SET usage_count = usage_count + 1'),
      [content, 'en', 'zh'],
    );
    expect(complete).not.toHaveBeenCalled();
  });

  it('returns the service-unavailable message when the LLM rejects', async () => {
    complete.mockRejectedValueOnce(new Error('Provider unavailable'));

    await expect(service.machineTranslate(content, 'en', 'zh', false)).resolves.toEqual({
      translatedContent: '[翻译服务暂时不可用]',
      provider: 'ai',
      usedMemory: false,
    });
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

describe('translateRSSItem', () => {
  it('reuses cached title and summary translations and writes them to the RSS item', async () => {
    mockQuery
      .mockResolvedValueOnce(queryResult({
        title: 'Tech news',
        summary: 'New chips were announced today.',
        language: 'en',
      }))
      .mockResolvedValueOnce(queryResult({ translated: '科技新闻', quality_score: '0.8' }))
      .mockResolvedValueOnce(queryResult({ translated: '今天发布了新款芯片。', quality_score: '1' }))
      .mockResolvedValueOnce(queryResult());

    const result = await translateRSSItem('item-1');

    expect(result).toMatchObject({
      title: { original: 'Tech news', translated: '科技新闻', fromCache: true },
      summary: {
        original: 'New chips were announced today.',
        translated: '今天发布了新款芯片。',
        fromCache: true,
      },
    });
    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE rss_items'),
      ['科技新闻', '今天发布了新款芯片。', 0.9, 'item-1'],
    );
  });

  it('returns the original title and summary if they already match the target language', async () => {
    mockQuery.mockResolvedValueOnce(queryResult({
      title: '科技新闻', summary: '今天发布了新款芯片。', language: 'zh',
    }));

    await expect(translateRSSItem('item-1')).resolves.toMatchObject({
      title: { original: '科技新闻', translated: '科技新闻', qualityScore: 1 },
      summary: { original: '今天发布了新款芯片。', translated: '今天发布了新款芯片。', qualityScore: 1 },
    });
    expect(mockQuery).toHaveBeenCalledOnce();
  });
});
