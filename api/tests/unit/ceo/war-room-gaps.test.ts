/**
 * War Room 阵型缺口：没有阵型快照时返回空，不再返回写死的三条示例
 */
import { describe, it, expect } from 'vitest';
import { listFormationGaps } from '../../../src/modules/ceo/rooms/war-room/service.js';

const deps = (rows: any[]) => ({ db: { query: async () => ({ rows }) } }) as any;

describe('listFormationGaps', () => {
  it('无快照时返回空数组', async () => {
    expect((await listFormationGaps(deps([]), 'ws')).items).toEqual([]);
  });
  it('有快照时返回快照里的缺口', async () => {
    const res = await listFormationGaps(deps([{ formation_data: { gaps: [{ text: 't', action: 'a', severity: 'info' }] } }]), 'ws');
    expect(res.items).toEqual([{ text: 't', action: 'a', severity: 'info' }]);
  });
});
