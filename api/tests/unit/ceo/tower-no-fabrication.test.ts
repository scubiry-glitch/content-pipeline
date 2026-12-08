/**
 * Tower 不再编造数据：热力图不混入演示图案；个人节奏无记录时不返回 11/29/56 默认值，睡眠/思考块不返回常数
 */
import { describe, it, expect } from 'vitest';
import { getTeamHeatmap, getPersonalRhythm } from '../../../src/modules/ceo/rooms/tower/heatmap-service.js';

const WS = '11111111-1111-1111-1111-111111111111';
const deps = (handler: (sql: string) => any[]) =>
  ({ db: { query: async (sql: string) => ({ rows: handler(sql) }) } }) as any;

describe('tower heatmap', () => {
  it('信号不足时返回空 cells + source=none，而不是合成图', async () => {
    const res = await getTeamHeatmap(deps(() => []), WS, {});
    expect(res.source).toBe('none');
    expect(res.cells).toEqual([]);
  });

  it('信号较少（mixed）时只用真实数据，不混合演示图案', async () => {
    // 6 个会议都在周一 10 点：周三 20 点（演示图案 0.95）必须为 0
    const handler = (sql: string) =>
      /due_at/.test(sql) ? [] : Array.from({ length: 6 }, () => ({ day: 0, hour: 10, n: 1 }));
    const res = await getTeamHeatmap(deps(handler), WS, {});
    if (res.cells.length > 0) {
      const wedNight = res.cells.find((c) => c.day === 2 && c.hour === 20);
      expect(wedNight?.intensity ?? 0).toBe(0);
    }
    expect(['real', 'mixed', 'none']).toContain(res.source);
  });
});

describe('tower personal rhythm', () => {
  it('本周无时间记录时 source=none，不返回编造的工时', async () => {
    const res = await getPersonalRhythm(deps(() => []), { workspaceId: WS });
    expect(res.source).toBe('none');
    expect(res.days).toEqual([]);
    expect(res.stats).toBeNull();
  });

  it('有记录时标为 estimated，睡眠/思考块为 null（无数据源）', async () => {
    const row = { total_hours: 50, deep_focus_hours: 12, meeting_hours: 25, target_focus_hours: 18 };
    const res = await getPersonalRhythm(deps(() => [row]), { workspaceId: WS });
    expect(res.source).toBe('estimated');
    expect(res.stats?.deepFocus.value).toBe(12);
    expect(res.stats?.sleep).toBeNull();
    expect(res.stats?.thinkBlocks).toBeNull();
  });
});
