import { describe, expect, it } from 'vitest';
import { funnelBottleneck } from '../src/apps/ceo/rooms/Tower/CommitmentFunnel';
import { weekSlots } from '../src/apps/ceo/rooms/Compass/RhythmPulse';
import { flowSummary } from '../src/apps/ceo/rooms/Tower/CommitmentFlow';

// ADR-006 P6.13：承诺漏斗卡点判断；每周时间走势的周位（缺的周留空，不画成 0）
describe('承诺漏斗卡点', () => {
  it('留存率最低的一级是卡点', () => {
    expect(funnelBottleneck({ total: 1933, named: 1123, namedDue: 201, namedDueDone: 1, namedDueLate: 175, doneAll: 9 }))
      // P6.15：全账本办结不到 5% 视为没人登记，「办结」不当卡点
      .toBe('卡在「定截止日」：落到人的 1123 条里只有 201 条（18%）定了截止日；定了截止日的 201 条里已逾期 175 条。');
    expect(funnelBottleneck({ total: 100, named: 20, namedDue: 18, namedDueDone: 15, namedDueLate: 1, doneAll: 15 }))
      .toMatch(/^卡在「落到人」/);
    expect(funnelBottleneck({ total: 100, named: 90, namedDue: 9, namedDueDone: 8, namedDueLate: 0, doneAll: 8 }))
      .toMatch(/^卡在「定截止日」/);
  });
});

describe('每周时间走势周位', () => {
  it('以最近有记录的周为终点排 8 周，缺的周 hasData=false', () => {
    const slots = weekSlots([
      { weekStart: '2026-11-23', mainHours: 10, branchHours: 1, firefightingHours: 0 },
      { weekStart: '2026-12-07', mainHours: 2, branchHours: 1, firefightingHours: 0.5 },
    ]);
    expect(slots).toHaveLength(8);
    expect(slots[7]).toMatchObject({ weekStart: '2026-12-07', total: 3.5, hasData: true });
    expect(slots[6]).toMatchObject({ weekStart: '2026-11-30', hasData: false, total: 0 });
    expect(slots[5]).toMatchObject({ weekStart: '2026-11-23', main: 10, hasData: true });
    expect(slots[0].weekStart).toBe('2026-10-19');
  });
  it('没有数据返回空', () => {
    expect(weekSlots([])).toEqual([]);
  });
});

describe('承诺进出一句话', () => {
  const b = (created: number, due: number, dueDone: number, dueLate: number) => ({ start: '2026-12-07', created, due, dueDone, dueLate });
  it('新增远快于办结时点出越堆越多', () => {
    expect(flowSummary({ unit: 'week', buckets: [b(86, 10, 0, 10), b(36, 19, 0, 0)] }))
      .toBe('近 2 周会上新增 122 条承诺，到期 29 条：办结 0、逾期 10——承诺在越堆越多，新增远快于办结。');
  });
  it('按月时说「个月」；没有进出时直说', () => {
    expect(flowSummary({ unit: 'month', buckets: [b(0, 0, 0, 0)] })).toBe('近 1 个月没有新增或到期的承诺。');
  });
});
