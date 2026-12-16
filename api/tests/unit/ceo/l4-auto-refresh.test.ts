/**
 * CEO L4 自动刷新闭环：把 dirty 的房间生成项入队（每个生成项最多每 N 天一次，已在队列的不重复入队）
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { enqueueDirtyCeoL4 } from '../../../src/modules/ceo/l4/autoRefresh.js';
import { CeoScheduler } from '../../../src/modules/ceo/pipelines/scheduler.js';

function fakeDb(rows: any[]) {
  const calls: Array<{ sql: string; params?: any[] }> = [];
  return {
    calls,
    query: async (sql: string, params?: any[]) => {
      calls.push({ sql, params });
      if (sql.includes('ceo:l4-auto-refresh-pick')) return { rows };
      return { rows: [] };
    },
  };
}

afterEach(() => { delete process.env.CEO_L4_AUTO_REFRESH; });

describe('enqueueDirtyCeoL4', () => {
  it('为每个可刷新的 dirty 项入队；workspace 级用 library，scope 级用 scope 的 kind', async () => {
    const db = fakeDb([
      { workspace_id: 'w1', scope_id: null, axis: 'compass-echo', scope_kind: null },
      { workspace_id: 'w1', scope_id: 's1', axis: 'boardroom-concerns', scope_kind: 'client' },
    ]);
    const enqueue = vi.fn(async () => ({ ok: true, runId: 'r' }));
    const res = await enqueueDirtyCeoL4({ db } as any, { enqueue });
    expect(res).toEqual({ picked: 2, enqueued: 2, failed: 0, disabled: false });
    expect(enqueue).toHaveBeenNthCalledWith(1, expect.anything(), expect.objectContaining({
      axis: 'compass-echo', workspaceId: 'w1', scopeId: null, scopeKind: 'library',
    }));
    expect(enqueue).toHaveBeenNthCalledWith(2, expect.anything(), expect.objectContaining({
      axis: 'boardroom-concerns', scopeId: 's1', scopeKind: 'client',
    }));
  });

  it('挑选 SQL 排除已在队列/运行中、以及最小间隔内跑过的生成项，并带上限', async () => {
    const db = fakeDb([]);
    await enqueueDirtyCeoL4({ db } as any, { minIntervalDays: 7, maxPerTick: 5, enqueue: vi.fn() });
    const pick = db.calls.find((c) => c.sql.includes('ceo:l4-auto-refresh-pick'))!;
    expect(pick.sql).toMatch(/state IN \('queued', 'running'\)/);
    expect(pick.sql).toMatch(/created_at > NOW\(\) - make_interval\(days => \$1::int\)/);
    expect(pick.params).toEqual([7, 5, ['balcony-prompt', 'boardroom-annotation', 'boardroom-promises', 'planning-daily-weekly']]);
    expect(pick.sql).toMatch(/d\.axis <> ALL\(\$3::text\[\]\)/);
  });

  it('CEO_L4_AUTO_REFRESH=0 时不查不入队', async () => {
    process.env.CEO_L4_AUTO_REFRESH = '0';
    const db = fakeDb([{ workspace_id: 'w1', scope_id: null, axis: 'compass-echo' }]);
    const enqueue = vi.fn();
    const res = await enqueueDirtyCeoL4({ db } as any, { enqueue });
    expect(res.disabled).toBe(true);
    expect(db.calls).toHaveLength(0);
    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe('CeoScheduler 每日档也触发 L4 自动刷新', () => {
  it('04:30 档调用 refreshL4 一次', async () => {
    const refreshL4 = vi.fn(async () => ({ picked: 0, enqueued: 0, failed: 0, disabled: false }));
    const s = new CeoScheduler({ db: { query: async () => ({ rows: [] }) } } as any, {
      refreshAttention: async () => ({ scopes: 0, inserted: 0, failed: 0 }),
      refreshL4,
    });
    await s.maybeDailyDerivedTick(new Date(2026, 11, 8, 4, 31));
    await s.maybeDailyDerivedTick(new Date(2026, 11, 8, 4, 50));
    expect(refreshL4).toHaveBeenCalledTimes(1);
  });
});
