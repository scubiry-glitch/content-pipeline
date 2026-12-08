/**
 * CEO 调度器：每日 04:30（服务器本地=悉尼）刷新派生的注意力分配，同一天只跑一次
 */
import { describe, it, expect, vi } from 'vitest';
import { CeoScheduler } from '../../../src/modules/ceo/pipelines/scheduler.js';

describe('CeoScheduler.maybeDailyDerivedTick', () => {
  it('04 点档且当天未跑过才执行，执行一次后当天不再执行', async () => {
    const refresh = vi.fn(async () => ({ scopes: 1, inserted: 2, failed: 0 }));
    const s = new CeoScheduler({ db: { query: async () => ({ rows: [] }) } } as any, { refreshAttention: refresh });
    await s.maybeDailyDerivedTick(new Date(2026, 11, 8, 3, 59));
    expect(refresh).not.toHaveBeenCalled();
    await s.maybeDailyDerivedTick(new Date(2026, 11, 8, 4, 30));
    await s.maybeDailyDerivedTick(new Date(2026, 11, 8, 4, 45));
    expect(refresh).toHaveBeenCalledTimes(1);
    await s.maybeDailyDerivedTick(new Date(2026, 11, 9, 4, 31));
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
