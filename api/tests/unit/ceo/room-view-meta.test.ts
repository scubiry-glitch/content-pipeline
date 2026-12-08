/**
 * CEO 房间 ViewMeta（ADR-006 P1.4 降级契约）：房间级与「标志 AI 功能」级的数据状态
 * —— 空 / 过期或降级 / 正常，统一成 kernel ViewMeta，供页头和面板显示（零 LLM）
 */
import { describe, it, expect } from 'vitest';
import { roomViewMeta, signatureViewMeta } from '../../../src/modules/ceo/rooms/viewMeta.js';
import { ROOM_FRESHNESS_SOURCES, getRoomFreshness } from '../../../src/modules/ceo/rooms/freshness.js';

const NOW = new Date('2026-12-08T00:00:00.000Z');

describe('roomViewMeta', () => {
  it('房间没有任何数据 → empty', () => {
    expect(roomViewMeta({ asOf: null, stale: true, sources: [], staleSources: [] }, false)).toEqual({
      source: 'unknown',
      freshness: null,
      display_state: 'empty',
    });
  });

  it('最新数据已过期 → degraded，freshness 仍给出截至时间', () => {
    const meta = roomViewMeta({ asOf: '2026-05-03T00:00:00.000Z', stale: true, sources: [], staleSources: [] }, false);
    expect(meta.display_state).toBe('degraded');
    expect(meta.freshness).toBe('2026-05-03T00:00:00.000Z');
  });

  it('新鲜 → ok', () => {
    const meta = roomViewMeta({ asOf: '2026-12-07T22:00:00.000Z', stale: false, sources: [], staleSources: [] }, false);
    expect(meta).toEqual({ source: 'unknown', freshness: '2026-12-07T22:00:00.000Z', display_state: 'ok' });
  });

  it('新鲜度查询本身失败 → degraded（不能装作正常）', () => {
    const meta = roomViewMeta({ asOf: null, stale: false, sources: [], staleSources: [] }, true);
    expect(meta.display_state).toBe('degraded');
  });
});

describe('signatureViewMeta', () => {
  it('从未生成 → empty', () => {
    expect(signatureViewMeta(null, { now: NOW })).toEqual({ source: 'unknown', freshness: null, display_state: 'empty' });
  });

  it('正常生成 → ok，freshness 取 generatedAt', () => {
    const meta = signatureViewMeta({ generatedAt: '2026-12-07T13:06:00.000Z', degraded: false }, { now: NOW });
    expect(meta).toEqual({ source: 'unknown', freshness: '2026-12-07T13:06:00.000Z', display_state: 'ok' });
  });

  it('生成时模型降级 → degraded', () => {
    const meta = signatureViewMeta({ generatedAt: '2026-12-07T13:06:00.000Z', degraded: true }, { now: NOW });
    expect(meta.display_state).toBe('degraded');
  });

  it('超过 staleAfterDays 没重新生成 → degraded', () => {
    const meta = signatureViewMeta({ generatedAt: '2026-11-01T00:00:00.000Z', degraded: false }, { now: NOW, staleAfterDays: 14 });
    expect(meta.display_state).toBe('degraded');
    expect(meta.freshness).toBe('2026-11-01T00:00:00.000Z');
  });

  it('generatedAt 缺失或非法 → 视为 degraded，freshness 为 null', () => {
    const meta = signatureViewMeta({ generatedAt: 'not-a-date' } as any, { now: NOW });
    expect(meta).toEqual({ source: 'unknown', freshness: null, display_state: 'degraded' });
  });
});

describe('getRoomFreshness · ViewMeta 与数据源', () => {
  function fakeDb(latest: Record<string, string | null>) {
    return {
      query: async () => ({
        rows: Object.entries(latest).map(([source, ts]) => ({ source, latest: ts ? new Date(ts) : null })),
      }),
    };
  }

  it('每个房间都把自己的标志 AI 功能表算作数据源', () => {
    expect(ROOM_FRESHNESS_SOURCES.compass).toContain('ceo_say_do_audits');
    expect(ROOM_FRESHNESS_SOURCES.situation).toContain('ceo_blindspot_radars');
    expect(ROOM_FRESHNESS_SOURCES.tower).toContain('ceo_tower_delay_shapes');
    expect(ROOM_FRESHNESS_SOURCES['war-room']).toContain('ceo_war_room_premortems');
    expect(ROOM_FRESHNESS_SOURCES.boardroom).toContain('ceo_boardroom_consistency');
    expect(ROOM_FRESHNESS_SOURCES.balcony).toContain('ceo_balcony_three_questions');
  });

  it('塔台不再把已隐藏的「时间 ROI」面板算作过期来源（P1 去伪）', () => {
    expect(ROOM_FRESHNESS_SOURCES.tower).not.toContain('ceo_time_roi');
  });

  it('每个房间附带 ViewMeta', async () => {
    const res = await getRoomFreshness(
      fakeDb({ mn_commitments: '2026-12-07T22:00:00Z', ceo_strategic_lines: '2026-05-03T00:00:00Z' }) as any,
      'ws-1',
      { now: NOW, staleAfterDays: 14 },
    );
    expect(res.rooms.tower.meta).toEqual({ source: 'unknown', freshness: '2026-12-07T22:00:00.000Z', display_state: 'ok' });
    expect(res.rooms.compass.meta.display_state).toBe('degraded');
    expect(res.rooms.balcony.meta.display_state).toBe('empty');
  });

  it('数据库失败时每个房间的 ViewMeta 都是 degraded', async () => {
    const res = await getRoomFreshness({ query: async () => { throw new Error('db down'); } } as any, 'ws-1', { now: NOW });
    for (const room of Object.keys(ROOM_FRESHNESS_SOURCES) as Array<keyof typeof res.rooms>) {
      expect(res.rooms[room].meta.display_state).toBe('degraded');
    }
  });
});
