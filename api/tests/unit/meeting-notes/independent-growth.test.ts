import { it, expect, vi } from 'vitest';
import { registerMeetingGrowth } from '../../../src/modules/meeting-notes/storylineGrowth.js';
const record = vi.hoisted(() => vi.fn());
vi.mock('../../../src/modules/content-library/index.js', () => ({ recordStorylineGrowth: record }));

function setup(kind = 'meeting', rows = [{ ws: 'w', enabled: true }]) {
  record.mockReset();
  const db = { query: vi.fn(async () => ({ rows })) };
  const tx = vi.fn(async (_ws: string, fn: Function) => fn(db));
  const logError = vi.fn();
  let fire!: (p: unknown) => Promise<void>;
  registerMeetingGrowth(
    {
      subscribe: (name, fn) => {
        expect(name).toBe('mn.run.completed');
        fire = fn;
      },
    },
    db,
    async () => ({ scope: { kind, id: 'm' } }),
    { tx, logError },
  );
  return { fire, tx, db, logError };
}

it('单场失败后可立即重投，修订不受建议的一分钟去重限制', async () => {
  const { fire, logError, db } = setup();
  record.mockRejectedValueOnce(new Error('busy'));
  await fire({ runId: 'r' });
  await fire({ runId: 'r' });
  await fire({ runId: 'r2' });
  expect(logError).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledTimes(3);
  expect(record).toHaveBeenCalledWith(db, 'w', 'm');
});
it('缺少运行、非会议及未知或不唯一工作区不写入', async () => {
  const { fire, db } = setup();
  await fire({});
  expect(db.query).not.toHaveBeenCalled();
  const off = setup('meeting', [{ ws: 'w', enabled: false }]);
  await off.fire({ runId: 'r' });
  expect(off.tx).not.toHaveBeenCalled();
  await setup('project').fire({ runId: 'r' });
  expect(record).not.toHaveBeenCalled();
  await setup('meeting', []).fire({ runId: 'r' });
  expect(record).not.toHaveBeenCalled();
  await setup('meeting', [
    { ws: 'w', enabled: true },
    { ws: 'other', enabled: true },
  ]).fire({ runId: 'r' });
  expect(record).not.toHaveBeenCalled();
});
