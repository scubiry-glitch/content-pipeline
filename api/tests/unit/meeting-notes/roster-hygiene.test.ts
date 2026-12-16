import { it, expect, vi } from 'vitest';
import { runMeetingHygieneForWorkspace } from '../../../src/modules/meeting-notes/hygiene/dailyHygiene.js';
import { runRosterInventory } from '../../../src/modules/meeting-notes/hygiene/rosterInventory.js';
import { refreshSameMeetings } from '../../../src/modules/meeting-notes/dedupe/sameMeetingRepository.js';

vi.mock('../../../src/modules/meeting-notes/hygiene/rosterInventory.js', () => ({ runRosterInventory: vi.fn() }));
vi.mock('../../../src/modules/meeting-notes/dedupe/sameMeetingRepository.js', () => ({
  refreshSameMeetings: vi.fn(async () => ({ meetings: 2, detected: [] })),
}));
vi.mock('../../../src/kernel/operations/dispatch.js', () => ({ requestReview: vi.fn(async () => true) }));
vi.mock('../../../src/modules/meeting-notes/titles/applySummaryTitles.js', () => ({
  applySummaryTitles: vi.fn(async () => ({ llmCalls: 0, rejected: [] })),
}));
const db = { query: vi.fn(async () => ({ rows: [] })) };

it('同场映射后运行盘点，派发参会人校对时不跳过盘点，回执只有计数', async () => {
  const counts = { created: 1, confirmed: 2, resolved: 2, backfilled: 4, review: 1 };
  vi.mocked(runRosterInventory).mockResolvedValueOnce(counts);
  expect(await runMeetingHygieneForWorkspace({ db }, 'ws')).toMatchObject({
    status: 'ok',
    roster: counts,
    reviewQueued: true,
  });
  expect(runRosterInventory).toHaveBeenCalledWith(db, 'ws');
  expect(vi.mocked(refreshSameMeetings).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(runRosterInventory).mock.invocationCallOrder[0],
  );
});

it('盘点失败继续其他步骤，回执不保存错误中的人名', async () => {
  vi.mocked(runRosterInventory).mockRejectedValueOnce(new Error('姓名敏感'));
  const result = await runMeetingHygieneForWorkspace({ db }, 'ws');
  expect(result.status).toBe('partial');
  expect(result.errors.join(' ')).toContain('roster');
  expect(JSON.stringify(result)).not.toContain('姓名敏感');
  expect(result.titles).toBeDefined();
});

it('同场映射失败时暂缓自动确认，避免重复导入被视作两场', async () => {
  vi.mocked(refreshSameMeetings).mockRejectedValueOnce(new Error('mapping'));
  vi.mocked(runRosterInventory).mockClear();
  const result = await runMeetingHygieneForWorkspace({ db }, 'ws');
  expect(result.status).toBe('partial');
  expect(runRosterInventory).not.toHaveBeenCalled();
});
