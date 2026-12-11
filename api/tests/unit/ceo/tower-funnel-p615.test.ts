/**
 * ADR-006 P6.15：承诺漏斗按会议月份拆开 + 承诺日历（星期 × 周）
 * - 每条承诺只落进一个去向，加总 = 该月总数；早于窗口或缺日期的归「更早」
 * - 日历只用日期：会上新增按会议日，到期按截止日（办结 / 逾期按 7 天宽限）
 */
import { describe, expect, it } from 'vitest';
import { buildCommitmentCalendar, buildFunnelCohorts, type DelayCommitment } from '../../../src/modules/ceo/rooms/tower/delayShape.js';

const base: DelayCommitment = {
  id: 'x', text: 't', ownerName: '刘静', unowned: false, status: 'in_progress', dueAt: null, overdueDays: 0,
  meetingId: 'm', meetingTitle: '', meetingDate: '2026-12-01', scopes: [], slipped: false,
};
const c = (p: Partial<DelayCommitment>): DelayCommitment => ({ ...base, ...p });

describe('P6.15 · 漏斗按月份拆开', () => {
  it('去向互斥：办结 > 无主 > 无截止 > 逾期 > 未逾期；窗口外归更早', () => {
    const rows = buildFunnelCohorts([
      c({ status: 'done', ownerName: '说话人 2' }),
      c({ ownerName: '说话人 1', dueAt: '2026-01-01' }),
      c({ unowned: true }),
      c({}),
      c({ dueAt: '2026-11-01' }),
      c({ dueAt: '2026-12-30' }),
      c({ meetingDate: '2026-11-15', dueAt: '2026-11-20', slipped: true }),
      c({ meetingDate: '2025-01-05' }),
      c({ meetingDate: '' }),
    ], '2026-12-11', 3);
    expect(rows.map((r) => r.month)).toEqual(['earlier', '2026-10-01', '2026-11-01', '2026-12-01']);
    expect(rows[3]).toEqual({ month: '2026-12-01', total: 6, done: 1, unowned: 2, noDue: 1, late: 1, open: 1 });
    expect(rows[2]).toMatchObject({ total: 1, late: 1 });
    expect(rows[0]).toMatchObject({ total: 2, noDue: 2 });
    for (const r of rows) expect(r.done + r.unowned + r.noDue + r.late + r.open).toBe(r.total);
  });

  it('没有更早的承诺时不出「更早」行', () => {
    const rows = buildFunnelCohorts([c({})], '2026-12-11', 2);
    expect(rows.map((r) => r.month)).toEqual(['2026-11-01', '2026-12-01']);
  });
});

describe('P6.15 · 承诺日历', () => {
  it('从 N 周前的周一到本周日；按会议日计新增、按截止日计到期', () => {
    const cal = buildCommitmentCalendar([
      c({ meetingDate: '2026-12-08' }),
      c({ meetingDate: '2026-12-08', dueAt: '2026-11-24' }),
      c({ meetingDate: '2026-12-02', dueAt: '2026-11-24', status: 'done' }),
      c({ meetingDate: '2026-12-02', dueAt: '2026-12-10' }), // 宽限内
      c({ meetingDate: '2020-01-01', dueAt: '2020-02-01' }), // 窗口外
    ], '2026-12-11', 3);
    expect(cal.start).toBe('2026-11-23');
    expect(cal.today).toBe('2026-12-11');
    expect(cal.days).toHaveLength(21);
    expect(cal.days.at(-1)!.date).toBe('2026-12-13');
    const at = (d: string) => cal.days.find((x) => x.date === d)!;
    expect(at('2026-12-08')).toMatchObject({ created: 2 });
    expect(at('2026-12-02')).toMatchObject({ created: 2 });
    expect(at('2026-11-24')).toMatchObject({ due: 2, dueDone: 1, dueLate: 1 });
    expect(at('2026-12-10')).toMatchObject({ due: 1, dueDone: 0, dueLate: 0 });
    expect(cal.days.reduce((n, d) => n + d.created, 0)).toBe(4);
  });
});
