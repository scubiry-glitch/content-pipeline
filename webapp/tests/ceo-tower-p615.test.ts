import { describe, expect, it } from 'vitest';
import { cohortTrend, doneUnrecorded, funnelBottleneckStep } from '../src/apps/ceo/rooms/Tower/CommitmentFunnel';
import { busiestDay, calendarWeeks, level } from '../src/apps/ceo/rooms/Tower/CommitmentFlow';

// ADR-006 P6.15：承诺漏斗加月份拆分；承诺进出改日历热力图
const f = (p: Partial<{ total: number; named: number; namedDue: number; namedDueDone: number; namedDueLate: number; doneAll: number }>) =>
  ({ total: 100, named: 50, namedDue: 40, namedDueDone: 1, namedDueLate: 20, doneAll: 2, ...p });

describe('漏斗卡点', () => {
  it('办结几乎没人登记时不把「办结」当卡点', () => {
    expect(doneUnrecorded(f({}))).toBe(true);
    expect(funnelBottleneckStep(f({}))).toBe(0);
    expect(funnelBottleneckStep(f({ doneAll: 30 }))).toBe(2);
  });
});

describe('按月趋势', () => {
  const c = (month: string, total: number, unowned: number, noDue: number) => ({ month, total, unowned, noDue, done: 0, late: 0, open: total - unowned - noDue });
  it('最近够量的月份对比之前', () => {
    expect(cohortTrend([c('earlier', 50, 30, 10), c('2026-11-01', 20, 2, 2), c('2026-12-01', 2, 2, 0)]))
      .toBe('11月会上的 20 条里 20% 没落到人或没截止日，之前是 80%——在好转。');
    expect(cohortTrend([c('2026-12-01', 3, 1, 1)])).toBeNull();
  });
});

describe('日历热力图', () => {
  it('按周切列、深浅分档、最忙的一天', () => {
    const days = Array.from({ length: 14 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, '0')}`, created: i === 3 ? 9 : 0, due: 0, dueDone: 0, dueLate: 0 }));
    const cal = { start: days[0].date, today: '2026-11-10', days };
    expect(calendarWeeks(cal).map((w) => w.length)).toEqual([7, 7]);
    expect(busiestDay(cal)?.date).toBe('2026-11-04');
    expect([0, 1, 2, 5, 8].map((n) => level(n, 10))).toEqual([0, 1, 2, 3, 4]);
  });
});
