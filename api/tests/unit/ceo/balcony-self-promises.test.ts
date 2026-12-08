/**
 * Balcony 自我承诺：改读规划台本人议程（ceo_planning_items），不再按反思心情猜兑现
 */
import { describe, it, expect } from 'vitest';
import { getSelfPromises } from '../../../src/modules/ceo/rooms/balcony/service.js';

const NOW = '2026-12-08T01:00:00.000Z'; // 悉尼 12-08 周二，本周一 = 12-07

function deps(rows: any[]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return { calls, d: { db: { query: async (sql: string, params: unknown[]) => { calls.push({ sql, params }); return { rows }; } } } as any };
}

describe('getSelfPromises', () => {
  it('done=已兑现；本周未完成=进行中；往周未完成=未兑现', async () => {
    const { d, calls } = deps([
      { id: '1', title: '定贵阳旅居方案', state: 'done', week_start: '2026-11-30', owner: null, review_on: null },
      { id: '2', title: '约 LP 季度沟通', state: 'delegated', week_start: '2026-12-07', owner: '小贝', review_on: '2026-12-11' },
      { id: '3', title: '复盘推理层尽调', state: 'planned', week_start: '2026-11-30', owner: null, review_on: null },
    ]);
    const res = await getSelfPromises(d, { workspaceId: 'ws', nowIso: NOW });
    expect(calls[0].sql).toMatch(/ceo_planning_items/);
    expect(calls[0].sql).not.toMatch(/ceo_balcony_reflections/);
    expect(res.items.map((x) => [x.what, x.tick])).toEqual([
      ['定贵阳旅居方案', 'kept'],
      ['约 LP 季度沟通', 'partial'],
      ['复盘推理层尽调', 'broken'],
    ]);
    expect(res.items[1].evidence).toContain('小贝');
    expect(res.summary).toMatchObject({ kept_count: 1, partial_count: 1, broken_count: 1 });
    // 兑现率只算已到期的（往周）：1 / 2
    expect(res.summary.kept_rate).toBe(0.5);
  });

  it('无议程时为空', async () => {
    const res = await getSelfPromises(deps([]).d, { workspaceId: 'ws', nowIso: NOW });
    expect(res.items).toEqual([]);
    expect(res.summary.kept_rate).toBe(0);
  });
});
