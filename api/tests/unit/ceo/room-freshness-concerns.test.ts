/**
 * G-B3：董事会厅的新鲜度来源（P1-6 / P1-7）。
 * 关切是最该被判断「新旧」的东西，却不在来源里；同时还在为已停用的
 * ceo_board_promises 白跑一次 UNION（listPromises 已改为只读 v_commitment_ledger）。
 */
import { describe, expect, it, vi } from 'vitest';
import { ROOM_FRESHNESS_SOURCES, getRoomFreshness } from '../../../src/modules/ceo/rooms/freshness.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

describe('G-B3 · 董事会厅新鲜度来源', () => {
  it('关切入列（boardroom 读 ceo_director_concerns）', () => {
    expect(ROOM_FRESHNESS_SOURCES.boardroom).toContain('ceo_director_concerns');
  });

  it('不再为已停用的 ceo_board_promises 发查询', async () => {
    const sqls: string[] = [];
    const deps = { query: async (sql: string) => (sqls.push(sql), { rows: [] }) } as any;
    await getRoomFreshness(deps, WS);
    expect(sqls).toHaveLength(1);
    expect(sqls[0]).not.toContain('ceo_board_promises');
    expect(sqls[0]).toContain('ceo_director_concerns');
  });

  it('关切的「最新」同时认可提出与回应（raised_at / resolved_at）', async () => {
    const sqls: string[] = [];
    const deps = { query: async (sql: string) => (sqls.push(sql), { rows: [] }) } as any;
    await getRoomFreshness(deps, WS);
    const seg = sqls[0].slice(sqls[0].indexOf("'ceo_director_concerns'"), sqls[0].indexOf('ceo_director_concerns', sqls[0].indexOf("'ceo_director_concerns'") + 1) + 200);
    expect(seg).toContain('raised_at');
    expect(seg).toContain('resolved_at');
  });
});