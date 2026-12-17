import { it, expect, vi } from 'vitest';
import { createIssueEncoder } from '../../../src/modules/content-library/storylines/issueEncoder.js';

it('模型只接收去重文本，缓存按工作区和模型隔离，模型异常或输入超限降级', async () => {
  const call = vi.fn(async (_root: string, texts: string[]) => texts.map(() => [[1, 0]]));
  const encode = createIssueEncoder(call);
  expect((await encode('ws', '/local', ['货物交接', '货物交接'])).mode).toBe('local');
  expect(call.mock.calls[0][1]).toEqual(['货物交接']);
  await encode('ws', '/local', ['货物交接']);
  expect(call).toHaveBeenCalledTimes(1);
  await encode('ws2', '/local', ['货物交接']);
  await encode('ws', '/another', ['货物交接']);
  expect(call).toHaveBeenCalledTimes(3);
  call.mockRejectedValueOnce(new Error('offline'));
  expect((await encode('ws', '/local', ['排期'])).mode).toBe('fallback');
  expect((await encode('ws', undefined, ['排期'])).mode).toBe('stage');
  expect(
    (
      await encode(
        'ws',
        '/local',
        Array.from({ length: 600 }, (_, i) => String(i)),
      )
    ).mode,
  ).toBe('fallback');
  expect(call).toHaveBeenCalledTimes(4);
});
