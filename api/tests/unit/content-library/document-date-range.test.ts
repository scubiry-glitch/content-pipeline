import { describe, expect, it } from 'vitest';
import { documentDateRange, withinDocumentDateRange } from '../../../src/modules/content-library/views/documentDateRange.js';
import { z } from 'zod';

const query = z.object(documentDateRange).strict();

describe('文档日期筛选参数', () => {
  it('接受 ISO 时间点，缺省时不出现该键', () => {
    expect(query.parse({ from: '2026-12-09T16:00:00.000Z' })).toEqual({ from: '2026-12-09T16:00:00.000Z' });
    expect(query.parse({ to: '2026-12-10T16:00:00.000Z' })).toEqual({ to: '2026-12-10T16:00:00.000Z' });
    expect(query.parse({})).toEqual({});
  });

  it('拒绝无法解析成时间的值和超长值', () => {
    expect(() => query.parse({ from: '昨天' })).toThrow(/from/);
    expect(() => query.parse({ to: '2026-13-40' })).toThrow(/to/);
    expect(() => query.parse({ from: 'x'.repeat(65) })).toThrow();
    expect(() => query.parse({ from: '' })).toThrow();
  });
});

describe('withinDocumentDateRange', () => {
  const at = '2026-12-10T02:00:00.000Z';

  it('没有筛选条件时全部匹配，包括没有时间的文档', () => {
    expect(withinDocumentDateRange(at, {})).toBe(true);
    expect(withinDocumentDateRange(null, {})).toBe(true);
    expect(withinDocumentDateRange(undefined, { from: undefined, to: undefined })).toBe(true);
  });

  it('只有开始时间时，早于开始的文档不匹配', () => {
    expect(withinDocumentDateRange(at, { from: '2026-12-10T02:00:00.000Z' })).toBe(true);
    expect(withinDocumentDateRange(at, { from: '2026-12-10T02:00:00.001Z' })).toBe(false);
  });

  it('只有结束时间时，到达结束时间的文档不匹配（结束时间不含）', () => {
    expect(withinDocumentDateRange(at, { to: '2026-12-10T02:00:00.000Z' })).toBe(false);
    expect(withinDocumentDateRange(at, { to: '2026-12-10T02:00:00.001Z' })).toBe(true);
  });

  it('启用筛选后，没有时间或时间无法解析的文档不显示', () => {
    expect(withinDocumentDateRange(null, { from: '2026-12-01T00:00:00.000Z' })).toBe(false);
    expect(withinDocumentDateRange('not-a-date', { to: '2027-01-01T00:00:00.000Z' })).toBe(false);
  });

  it('两端都给时取闭开区间', () => {
    const range = { from: '2026-12-10T00:00:00.000Z', to: '2026-12-11T00:00:00.000Z' };
    expect(withinDocumentDateRange(at, range)).toBe(true);
    expect(withinDocumentDateRange('2026-12-11T00:00:00.000Z', range)).toBe(false);
    expect(withinDocumentDateRange('2026-12-09T23:59:59.999Z', range)).toBe(false);
  });
});
