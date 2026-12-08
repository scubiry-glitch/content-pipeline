/**
 * CEO 房间数据新鲜度：每个房间关键表的最新写入时间 + 是否过期（零 LLM）
 */
import { describe, it, expect } from 'vitest';
import { ROOM_FRESHNESS_SOURCES, getRoomFreshness } from '../../../src/modules/ceo/rooms/freshness.js';

const NOW = new Date('2026-12-08T00:00:00.000Z');

function fakeDb(latest: Record<string, string | null>) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return {
    calls,
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      const rows = Object.entries(latest).map(([source, ts]) => ({ source, latest: ts ? new Date(ts) : null }));
      return { rows };
    },
  };
}

describe('getRoomFreshness', () => {
  it('六个房间都有数据源定义', () => {
    expect(Object.keys(ROOM_FRESHNESS_SOURCES).sort()).toEqual(
      ['balcony', 'boardroom', 'compass', 'situation', 'tower', 'war-room'].sort(),
    );
  });

  it('按房间汇总最新时间，并标出过期的数据源', async () => {
    const db = fakeDb({
      ceo_strategic_lines: '2026-05-03T00:00:00Z',
      ceo_strategic_echos: '2026-05-03T00:00:00Z',
      ceo_attention_alloc: '2026-05-02T00:00:00Z',
      ceo_briefs: '2026-05-03T00:00:00Z',
      mn_commitments: '2026-12-07T22:00:00Z',
      ceo_time_roi: null,
    });
    const res = await getRoomFreshness(db as any, 'ws-1', { now: NOW, staleAfterDays: 14 });

    expect(res.rooms.compass.asOf).toBe('2026-05-03T00:00:00.000Z');
    expect(res.rooms.compass.stale).toBe(true);
    expect(res.rooms.compass.staleSources.map((s) => s.source)).toContain('ceo_attention_alloc');

    // Tower：账本是新鲜的，但注意力分配过期、「拖延的形状」从未生成；隐藏的时间 ROI 不计入
    expect(res.rooms.tower.asOf).toBe('2026-12-07T22:00:00.000Z');
    expect(res.rooms.tower.stale).toBe(false);
    expect(res.rooms.tower.staleSources.map((s) => s.source).sort()).toEqual(['ceo_attention_alloc', 'ceo_tower_delay_shapes']);
    expect(res.rooms.tower.sources.find((s) => s.source === 'ceo_tower_delay_shapes')?.latest).toBeNull();
    expect(res.rooms.tower.sources.some((s) => s.source === 'ceo_time_roi')).toBe(false);
  });

  it('查询带 workspace 过滤参数，且只发一条 SQL', async () => {
    const db = fakeDb({});
    await getRoomFreshness(db as any, 'ws-1', { now: NOW });
    expect(db.calls).toHaveLength(1);
    expect(db.calls[0].params).toContain('ws-1');
    expect(db.calls[0].sql).toContain('workspace_id');
  });

  it('数据库失败时降级：全部标为未知而不是抛错', async () => {
    const db = { query: async () => { throw new Error('db down'); } };
    const res = await getRoomFreshness(db as any, 'ws-1', { now: NOW });
    expect(res.degraded).toBe(true);
    expect(res.rooms.compass.asOf).toBeNull();
  });
});
