import { expect, it, vi } from 'vitest';
import { readStorylineLedger } from '../../../src/modules/meeting-notes/l3/storylineLedger.js';

it('多个前序决策不能任意选取其中一条作为唯一历史', async () => {
  const rows = [
    { id: 'a', successor: 'c' },
    { id: 'b', successor: 'c' },
    { id: 'c', successor: 'd' },
    { id: 'd' },
  ].map((r) => ({ ...r, kind: 'decision' }));
  const ledger = await readStorylineLedger({ query: vi.fn().mockResolvedValue({ rows }) }, 'ws', null);
  expect(ledger.find((f) => f.id === 'c')?.supersedes).toBeUndefined();
  expect(ledger.find((f) => f.id === 'd')?.supersedes).toBe('c');
});
