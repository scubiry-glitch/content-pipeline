import { beforeEach, describe, expect, it, vi } from 'vitest';
import { query } from '../../src/db/connection.js';
import { TranslationService } from '../../src/services/i18nService.js';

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
