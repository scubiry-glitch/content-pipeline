/**
 * Compass 战略回响：支持 lineIds 批量查询，替代前端按主线逐条请求（N+1）
 */
import { describe, it, expect } from 'vitest';
import { listStrategicEchos } from '../../../src/modules/ceo/rooms/compass/service.js';

function deps(rows: any[] = []) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return { calls, d: { db: { query: async (sql: string, params: unknown[]) => { calls.push({ sql, params }); return { rows }; } } } as any };
}

describe('listStrategicEchos 批量', () => {
  it('lineIds 一次查询取回多条主线的回响', async () => {
    const { calls, d } = deps([{ id: 'e1', line_id: 'l1' }, { id: 'e2', line_id: 'l2' }]);
    const res = await listStrategicEchos(d, 'ws', { lineIds: ['l1', 'l2'] });
    expect(res.items).toHaveLength(2);
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toContain('ANY(');
    expect(calls[0].params[0]).toEqual(['l1', 'l2']);
  });

  it('单个 lineId 保持原行为', async () => {
    const { calls, d } = deps([]);
    await listStrategicEchos(d, 'ws', { lineId: 'l1' });
    expect(calls[0].params[0]).toEqual(['l1']);
  });

  it('都没传返回空且不查库', async () => {
    const { calls, d } = deps([]);
    expect((await listStrategicEchos(d, 'ws', {})).items).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});
