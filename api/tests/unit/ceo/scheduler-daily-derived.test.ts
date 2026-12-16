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

describe('CeoScheduler.maybeMomentDailyPushTick', () => {
  it('按北京时间每日 08:30（含周末）触发一次，非窗口期与同日重复 tick 不再触发', async () => {
    const runMomentPush = vi.fn(async () => ({ pushed: 2, skipped: 0, failed: 0 }));
    const s = new CeoScheduler({ db: { query: async () => ({ rows: [] }) } } as any, { runMomentPush });

    // 周六 UTC 00:20 = 北京 08:20（未到 08:30）
    await s.maybeMomentDailyPushTick(new Date('2026-12-19T00:20:00Z'));
    expect(runMomentPush).not.toHaveBeenCalled();

    // 周六 UTC 00:31 = 北京 08:31（命中！）
    await s.maybeMomentDailyPushTick(new Date('2026-12-19T00:31:00Z'));
    await s.maybeMomentDailyPushTick(new Date('2026-12-19T00:45:00Z'));
    expect(runMomentPush).toHaveBeenCalledTimes(1);

    // 周日 UTC 00:32 = 北京 08:32（次日再次命中）
    await s.maybeMomentDailyPushTick(new Date('2026-12-20T00:32:00Z'));
    expect(runMomentPush).toHaveBeenCalledTimes(2);
  });
});
