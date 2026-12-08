/**
 * CEO 房间前端数据状态纯函数（webapp/.../rooms/_shared/freshnessMath.ts）
 */
import { describe, it, expect } from 'vitest';
import { fractionToPercent, staleness, latestDate } from '../../../../webapp/src/prototype/ceo/internal/rooms/_shared/freshnessMath.js';

describe('freshnessMath', () => {
  it('fractionToPercent: 0–1 比例转 0–100；已是百分比不放大；空值为 0', () => {
    expect(fractionToPercent(0.42)).toBe(42);
    expect(fractionToPercent(1)).toBe(100);
    expect(fractionToPercent(42)).toBe(42);
    expect(fractionToPercent(null)).toBe(0);
    expect(fractionToPercent(undefined)).toBe(0);
  });

  it('staleness: 按悉尼日历日算距今天数，超过 14 天为过期', () => {
    const now = new Date('2026-12-08T10:00:00+11:00');
    expect(staleness('2026-12-01', now)).toEqual({ asOf: '2026-12-01', days: 7, stale: false });
    expect(staleness('2026-05-05', now)).toEqual({ asOf: '2026-05-05', days: 217, stale: true });
    expect(staleness(null, now)).toBeNull();
    expect(staleness('not-a-date', now)).toBeNull();
  });

  it('latestDate: 取最新一天', () => {
    expect(latestDate(['2026-05-01', null, '2026-05-05T03:00:00Z', undefined])).toBe('2026-05-05');
    expect(latestDate([null, undefined])).toBeNull();
  });
});
