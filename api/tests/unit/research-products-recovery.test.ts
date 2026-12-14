import { it, expect, vi } from 'vitest';
import { recoverStage } from '../../src/modules/research-products/recovery.js';

it.each([
  ['model', Error('Claude generation failed: TypeError: fetch failed')],
  ['chrome', Object.assign(Error('Command failed'), { killed: true })],
  ['chrome', Object.assign(Error('Command failed'), { code: 1 })],
] as const)('retries transient %s failures with a fresh attempt', async (stage, error) => {
  const work = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce('ok');
  await expect(recoverStage(stage, work, async () => {})).resolves.toBe('ok');
  expect(work.mock.calls).toEqual([[0],[1]]);
});

it('bounds outages and never retries access or validation failures', async () => {
  for (const [stage, error, count] of [
    ['model', Error('fetch failed'), 3],
    ['chrome', Object.assign(Error('crash'), { signal: 'SIGABRT' }), 2],
    ['model', Error('HTTP 403'), 1],
    ['chrome', Object.assign(Error('missing'), { code: 'ENOENT' }), 1],
    ['model', Error('invalid JSON'), 1],
  ] as const) {
    const work = vi.fn().mockRejectedValue(error);
    await expect(recoverStage(stage, work, async () => {})).rejects.toBe(error);
    expect(work).toHaveBeenCalledTimes(count);
  }
});
