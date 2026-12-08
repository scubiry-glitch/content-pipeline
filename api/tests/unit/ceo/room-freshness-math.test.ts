/**
 * CEO 房间前端数据状态纯函数（webapp/.../rooms/_shared/freshnessMath.ts）
 */
import { describe, it, expect } from 'vitest';
import { fractionToPercent, staleness, latestDate, roomBadge } from '../../../../webapp/src/apps/ceo/rooms/_shared/freshnessMath.js';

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

  it('staleness: 带时间的时间戳按悉尼日期取日（悉尼上午写入的数据不算成"昨天"）', () => {
    const now = new Date('2026-12-08T12:00:00+11:00');
    // 2026-12-07T22:00Z = 悉尼 12-08 09:00
    expect(staleness('2026-12-07T22:00:00.000Z', now)).toEqual({ asOf: '2026-12-08', days: 0, stale: false });
  });

  it('latestDate: 取最新一天', () => {
    expect(latestDate(['2026-05-01', null, '2026-05-05T03:00:00Z', undefined])).toBe('2026-05-05');
    expect(latestDate([null, undefined])).toBeNull();
  });
});

describe('roomBadge（页头徽标读房间 ViewMeta）', () => {
  const NOW = new Date('2026-12-08T01:00:00.000Z'); // 悉尼 12-08 中午

  it('meta=empty → 暂无数据，告警色', () => {
    expect(roomBadge({ asOf: null, stale: true, staleSources: [], meta: { freshness: null, display_state: 'empty' } }, NOW))
      .toEqual({ text: '暂无数据', warn: true });
  });

  it('meta=ok → 数据截至 X · 今天；有个别来源过期时附注 N 项过期并告警', () => {
    const base = { asOf: '2026-12-07T22:00:00.000Z', stale: false, meta: { freshness: '2026-12-07T22:00:00.000Z', display_state: 'ok' as const } };
    // 2026-12-07T22:00Z = 悉尼 12-08 09:00 → 今天
    expect(roomBadge({ ...base, staleSources: [] }, NOW)).toEqual({ text: '数据截至 2026-12-08 · 今天', warn: false });
    expect(roomBadge({ ...base, staleSources: [{ label: '兵棋推演' }] }, NOW)).toEqual({ text: '数据截至 2026-12-08 · 今天 · 1 项过期', warn: true });
  });

  it('meta=degraded → 告警，且以 meta.freshness 为准', () => {
    const b = roomBadge({ asOf: '2026-05-03T00:00:00.000Z', stale: true, staleSources: [], meta: { freshness: '2026-05-03T00:00:00.000Z', display_state: 'degraded' } }, NOW);
    expect(b.warn).toBe(true);
    expect(b.text.startsWith('数据截至 2026-05-03')).toBe(true);
  });

  it('旧后端没有 meta 时按 asOf / stale 推断（向后兼容）', () => {
    expect(roomBadge({ asOf: null, stale: true, staleSources: [] }, NOW)).toEqual({ text: '暂无数据', warn: true });
    expect(roomBadge({ asOf: '2026-12-08T00:30:00.000Z', stale: false, staleSources: [] }, NOW)).toEqual({ text: '数据截至 2026-12-08 · 今天', warn: false });
  });
});
