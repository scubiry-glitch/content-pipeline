/**
 * 注意力分配聚合：按会议业务日期（v_mn_meeting.meeting_date）分周，不再用入库时间；写 project_id
 */
import { describe, it, expect } from 'vitest';
import { aggregateAttentionAlloc, refreshAttentionForActiveScopes } from '../../../src/modules/ceo/aggregators/attention-alloc.js';

function fakeDb(meetings: any[], scopes: any[] = []) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return {
    calls,
    deps: {
      db: {
        query: async (sql: string, params: unknown[] = []) => {
          calls.push({ sql, params });
          if (/FROM mn_scopes/.test(sql)) return { rows: scopes };
          if (/SELECT/.test(sql) && /v_mn_meeting/.test(sql)) return { rows: meetings };
          return { rows: [], rowCount: 1 };
        },
      },
    } as any,
  };
}

describe('aggregateAttentionAlloc', () => {
  it('按 meeting_date 分周（悉尼周一），写入 project_id', async () => {
    const { deps, calls } = fakeDb([
      { id: 'm1', title: '战略主线评审', duration_min: 90, meeting_date: '2026-12-02' },
      { id: 'm2', title: '供应商排查', duration_min: null, meeting_date: '2026-12-03' },
      { id: 'm3', title: '装修专题', duration_min: 30, meeting_date: '2026-11-25' },
    ]);
    const res = await aggregateAttentionAlloc(deps, 'scope-1');
    const select = calls.find((c) => /v_mn_meeting/.test(c.sql))!;
    expect(select.sql).toMatch(/meeting_date/);
    expect(select.sql).not.toMatch(/a\.created_at >/);
    const inserts = calls.filter((c) => /INSERT INTO ceo_attention_alloc/.test(c.sql));
    expect(inserts.every((c) => /project_id/.test(c.sql))).toBe(true);
    const rows = inserts.map((c) => c.params);
    // 12-02/12-03 属于 11-30 那周；11-25 属于 11-23 那周
    expect(rows).toContainEqual(['scope-1', '2026-11-30', 1.5, 'main']);
    expect(rows).toContainEqual(['scope-1', '2026-11-30', 1, 'firefighting']);
    expect(rows).toContainEqual(['scope-1', '2026-11-23', 0.5, 'branch']);
    expect(res).toEqual({ inserted: 3, weeks: 2 });
  });
});

describe('refreshAttentionForActiveScopes', () => {
  it('只刷新近 120 天有会议的项目 scope', async () => {
    const { deps, calls } = fakeDb([], [{ id: 's1' }, { id: 's2' }]);
    const res = await refreshAttentionForActiveScopes(deps);
    expect(calls[0].sql).toMatch(/FROM mn_scopes/);
    expect(calls[0].sql).toMatch(/kind = 'project'/);
    expect(res.scopes).toBe(2);
  });
});
