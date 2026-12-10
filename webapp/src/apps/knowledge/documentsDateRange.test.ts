import { describe, expect, it } from 'vitest';
import { dateRangeParams, isDateInputValue } from './documentsDateRange';

/** 按本机时区读回时间点，断言与运行环境的时区无关。 */
const localParts = (iso: string) => {
  const d = new Date(iso);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()];
};

describe('文档日期筛选参数', () => {
  it('两项都为空时不带任何参数', () => {
    expect(dateRangeParams('', '')).toEqual({});
  });

  it('开始日期换算成本地当天 0 点', () => {
    const params = dateRangeParams('2026-12-10', '');
    expect(Object.keys(params)).toEqual(['from']);
    expect(localParts(params.from!)).toEqual([2026, 12, 10, 0, 0, 0]);
  });

  it('结束日期换算成本地次日 0 点，接口按“不含该时间点”比较', () => {
    const params = dateRangeParams('', '2026-12-10');
    expect(Object.keys(params)).toEqual(['to']);
    expect(localParts(params.to!)).toEqual([2026, 12, 11, 0, 0, 0]);
  });

  it('跨月、跨年的结束日期也能正确换算', () => {
    expect(localParts(dateRangeParams('', '2026-12-31').to!)).toEqual([2027, 1, 1, 0, 0, 0]);
    expect(localParts(dateRangeParams('2026-02-28', '2026-02-28').to!)).toEqual([2026, 3, 1, 0, 0, 0]);
  });

  it('不是真实日期的输入被忽略', () => {
    expect(isDateInputValue('2026-02-31')).toBe(false);
    expect(isDateInputValue('2026-13-01')).toBe(false);
    expect(isDateInputValue('')).toBe(false);
    expect(isDateInputValue('2024-02-29')).toBe(true);
    expect(dateRangeParams('2026-02-31', '昨天')).toEqual({});
  });
});
