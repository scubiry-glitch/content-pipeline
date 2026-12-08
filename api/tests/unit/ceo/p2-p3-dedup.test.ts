/**
 * P2 承诺单一出处 + P3 回声与外脑归位契约测试
 */
import { describe, it, expect, vi } from 'vitest';
import { listPromises, getBoardroomDashboard } from '../../../src/modules/ceo/rooms/boardroom/service.js';
import { MANUAL_ONLY_AXES } from '../../../src/modules/ceo/l4/autoRefresh.js';
import { ROOM_FRESHNESS_SOURCES } from '../../../src/modules/ceo/rooms/freshness.js';

describe('P2 承诺单一出处', () => {
  it('董事会 listPromises 只读 v_commitment_ledger，不再查 ceo_board_promises', async () => {
    const sqls: string[] = [];
    const deps: any = {
      db: {
        query: vi.fn(async (sql: string) => {
          sqls.push(sql);
          return { rows: [{ id: 'c1', what: '交付方案', owner: '张三', status: 'in_progress', source: 'mn' }] };
        }),
      },
    };
    const r = await listPromises(deps, 'ws-1', {});
    expect(r.items).toHaveLength(1);
    expect(sqls.some((s) => /v_commitment_ledger/.test(s))).toBe(true);
    expect(sqls.some((s) => /ceo_board_promises/.test(s))).toBe(false);
  });

  it('董事会 getBoardroomDashboard 承诺统计只读 v_commitment_ledger', async () => {
    const sqls: string[] = [];
    const deps: any = {
      db: {
        query: vi.fn(async (sql: string) => {
          sqls.push(sql);
          if (/v_commitment_ledger/.test(sql)) return { rows: [{ status: 'late', n: 3 }, { status: 'done', n: 2 }] };
          return { rows: [] };
        }),
      },
    };
    const d = await getBoardroomDashboard(deps, 'ws-1');
    expect(d.promiseStats).toEqual({ total: 5, done: 2, in_progress: 0, late: 3 });
    expect(sqls.some((s) => /ceo_board_promises/.test(s))).toBe(false);
  });

  it('自动刷新已停用 boardroom-promises，且董事会新鲜度跟踪 mn_commitments', () => {
    expect(MANUAL_ONLY_AXES).toContain('boardroom-promises');
    expect(ROOM_FRESHNESS_SOURCES.boardroom).toContain('mn_commitments');
    expect(ROOM_FRESHNESS_SOURCES.boardroom).not.toContain('ceo_board_promises');
  });
});
