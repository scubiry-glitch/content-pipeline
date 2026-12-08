// P0.4 单元测试：事务性 Outbox 逻辑校验（mock DB）
import { describe, it, expect, vi } from 'vitest';
import {
  publish,
  computeBackoffMs,
  claimAndProcessOnce,
  type OutboxQueryClient,
  type OutboxPool,
} from '../../../src/kernel/events/index.js';

describe('kernel/events outbox 单元测试', () => {
  it('computeBackoffMs 按指数退避增长并受上限封顶', () => {
    expect(computeBackoffMs(1, 500, 10_000)).toBe(500);
    expect(computeBackoffMs(2, 500, 10_000)).toBe(1000);
    expect(computeBackoffMs(3, 500, 10_000)).toBe(2000);
    expect(computeBackoffMs(6, 500, 10_000)).toBe(10_000);
  });

  it('publish 强制校验 workspaceId 与 type 非空', async () => {
    const tx: OutboxQueryClient = { query: vi.fn() };
    await expect(
      publish(tx, { workspaceId: '', type: 'mn.relation.changed', payload: {} }),
    ).rejects.toThrow(/workspaceId/i);
    await expect(
      publish(tx, { workspaceId: 'ws-1', type: '   ', payload: {} }),
    ).rejects.toThrow(/type/i);
    expect(tx.query).not.toHaveBeenCalled();
  });

  it('publish 在同一事务写入 kernel_outbox 并触发 pg_notify', async () => {
    const calls: Array<{ sql: string; params?: any[] }> = [];
    const tx: OutboxQueryClient = {
      query: vi.fn(async (sql: string, params?: any[]) => {
        calls.push({ sql, params });
        if (sql.includes('INSERT INTO kernel_outbox')) {
          return { rows: [{ id: 'evt-123', created_at: '2026-12-07T00:00:00Z' }] };
        }
        return { rows: [] };
      }),
    };

    const res = await publish(tx, {
      workspaceId: 'ws-uuid-1',
      type: 'meeting.analyzed',
      payload: { meetingId: 'm-1' },
    });

    expect(res.id).toBe('evt-123');
    expect(calls[0].sql).toContain('INSERT INTO kernel_outbox');
    expect(calls[0].params?.[0]).toBe('ws-uuid-1');
    expect(calls[0].params?.[1]).toBe('meeting.analyzed');
    expect(calls.some((c) => c.sql.includes('pg_notify'))).toBe(true);
  });

  it('claimAndProcessOnce 成功时以 workspaceId 调用 handler 并写入 kernel_outbox_consumed', async () => {
    const sqlLog: string[] = [];
    const client = {
      query: vi.fn(async (sql: string) => {
        sqlLog.push(sql);
        if (sql.includes('INSERT INTO kernel_outbox_consumed')) return { rows: [{ event_id: 'evt-1' }] };
        if (sql.includes('SKIP LOCKED')) {
          return {
            rows: [
              {
                id: 'evt-1',
                workspace_id: 'ws-1',
                type: 'relation.changed',
                payload: { relationIds: ['r1'] },
                attempts: 0,
                max_attempts: 3,
                created_at: '2026-12-07T00:00:00Z',
              },
            ],
          };
        }
        return { rows: [] };
      }),
      release: vi.fn(),
    };
    const pool: OutboxPool = { connect: vi.fn(async () => client as any) };
    const handler = vi.fn(async () => {});

    const processed = await claimAndProcessOnce(pool, 'ceo-dirty', 'relation.changed', handler);

    expect(processed).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'evt-1',
        workspaceId: 'ws-1',
        type: 'relation.changed',
        payload: { relationIds: ['r1'] },
      }),
      expect.objectContaining({ workspaceId: 'ws-1', consumer: 'ceo-dirty' }),
    );
    expect(sqlLog.some((s) => s.includes('INSERT INTO kernel_outbox_consumed'))).toBe(true);
    expect(sqlLog[sqlLog.length - 1]).toBe('COMMIT');
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it('handler 抛错时回滚 savepoint、递增 attempts，超限时转入 dead_letter', async () => {
    const updates: Array<{ sql: string; params?: any[] }> = [];
    const client = {
      query: vi.fn(async (sql: string, params?: any[]) => {
        if (sql.includes('INSERT INTO kernel_outbox_consumed')) return { rows: [{ event_id: 'evt-fail' }] };
        if (sql.includes('UPDATE kernel_outbox')) updates.push({ sql, params });
        if (sql.includes('INSERT INTO kernel_outbox_consumed')) return { rows: [{ event_id: 'evt-fail' }] };
        if (sql.includes('SKIP LOCKED')) {
          return {
            rows: [
              {
                id: 'evt-fail',
                workspace_id: 'ws-1',
                type: 'relation.changed',
                payload: {},
                attempts: 2,
                max_attempts: 3,
                created_at: '2026-12-07T00:00:00Z',
              },
            ],
          };
        }
        return { rows: [] };
      }),
      release: vi.fn(),
    };
    const pool: OutboxPool = { connect: vi.fn(async () => client as any) };
    const handler = vi.fn(async () => {
      throw new Error('boom');
    });

    const processed = await claimAndProcessOnce(pool, 'ceo-dirty', 'relation.changed', handler);

    expect(processed).toBe(true);
    expect(updates).toHaveLength(1);
    expect(updates[0].params).toContain('dead_letter');
    expect(updates[0].params).toContain('boom');
  });
});
