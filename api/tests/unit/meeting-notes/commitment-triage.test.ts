/**
 * 承诺清理队列：逾期未结 + 久无截止日，按工作区读 v_commitment_ledger（零 LLM）
 */
import { describe, it, expect } from 'vitest';
import { readCommitmentTriage } from '../../../src/modules/meeting-notes/l3/commitmentTriage.js';

function fakeDb() {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return {
    calls,
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (/COUNT\(\*\)/i.test(sql)) return { rows: [{ overdue: 210, no_due: 110, unowned: 449, open_total: 1800, closed_7d: 3 }] };
      if (/due_at\s*</.test(sql)) return { rows: [{ id: 'a', text: '交尽调包', owner_name: '陈默', due_at: new Date('2026-11-01T00:00:00Z'), state: 'slipped', meeting_id: 'm1', overdue_days: 37 }] };
      return { rows: [{ id: 'b', text: '约 LP', owner_name: null, due_at: null, state: 'on_track', meeting_id: 'm2', created_at: new Date('2026-08-01T00:00:00Z') }] };
    },
  };
}

describe('readCommitmentTriage', () => {
  it('返回两个队列与计数，且按工作区过滤', async () => {
    const db = fakeDb();
    const res = await readCommitmentTriage(db as any, { workspaceId: 'ws-1', limit: 10 });
    expect(res.counts).toEqual({ overdue: 210, noDue: 110, unowned: 449, openTotal: 1800, closed7d: 3 });
    expect(res.overdue[0]).toMatchObject({ id: 'a', ownerName: '陈默', state: 'slipped', overdueDays: 37 });
    expect(res.noDue[0]).toMatchObject({ id: 'b', ownerName: null, dueAt: null });
    for (const c of db.calls) {
      expect(c.sql).toMatch(/v_commitment_ledger/);
      expect(c.params).toContain('ws-1');
    }
  });

  it('limit 有上限，无工作区直接返回空', async () => {
    const db = fakeDb();
    await readCommitmentTriage(db as any, { workspaceId: 'ws-1', limit: 9999 });
    expect(db.calls.some((c) => c.params.includes(50))).toBe(true);
    const empty = await readCommitmentTriage(fakeDb() as any, { workspaceId: null });
    expect(empty.overdue).toEqual([]);
  });
});
