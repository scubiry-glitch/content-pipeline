import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDispatch, localMac } from '../../../src/kernel/operations/dispatch.js';

function gate() {
  let open!: () => void;
  const waiting = new Promise<void>(resolve => { open = resolve; });
  return { open, waiting };
}

type Result = { rows: Record<string, unknown>[] };
function fixture() {
  const control = { online: true };
  const query = vi.fn(async (sql: string, _args?: unknown[]): Promise<Result> => {
    if (sql.includes('to_regclass')) return { rows: [{ ready: true }] };
    if (sql.includes('FROM workspaces')) return { rows: [{ id: 'ws' }] };
    if (sql.startsWith('UPDATE dispatch_workers')) return { rows: [{ workspace_id: 'ws' }] };
    if (sql.includes('FROM dispatch_workers')) return { rows: [{worker: localMac, features: ['document'], free: 1}] };
    if (sql.startsWith('INSERT INTO dispatch_')) return { rows: [{}] };
    return { rows: [] };
  });
  const log = vi.fn();
  const start = () => createDispatch({
    worker: localMac, features: ['document'], query, log, online: () => control.online,
    tx: async (_ws, run) => run({ query }),
  });
  return { start, query, control, log };
}

describe('dispatch degradation', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('backs off repeated registration failures, caps waits, resets on recovery and logs no DB details', async () => {
    const { start, query, log } = fixture();
    const normal = query.getMockImplementation()!;
    query.mockRejectedValue(Error('secret connection info'));
    const dispatch = start();
    await dispatch.tick();
    for (const delay of [30_000, 60_000, 120_000, 120_000]) {
      const count = query.mock.calls.length;
      await dispatch.tick();
      await dispatch.run('ws', 'document', async () => {});
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(query).toHaveBeenCalledTimes(count);
      await vi.advanceTimersByTimeAsync(1);
      expect(query).toHaveBeenCalledTimes(count + 1);
    }
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
    query.mockImplementation(normal);
    await vi.advanceTimersByTimeAsync(120_000);
    query.mockReset().mockRejectedValue(Error('down'));
    await dispatch.tick();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(query).toHaveBeenCalledTimes(2);
    await dispatch.stop();
  });

  it('keeps a single outstanding pulse across slow timer ticks and manual probes', async () => {
    const { start, query } = fixture();
    const wait = gate();
    query.mockImplementationOnce(async () => { await wait.waiting; return { rows: [] }; });
    const dispatch = start();
    const pending = dispatch.tick();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(dispatch.tick()).toBe(pending);
    expect(query).toHaveBeenCalledTimes(1);
    wait.open();
    await dispatch.stop();
  });

  it('renews only owned, unexpired active leases while the exchange is offline', async () => {
    const { start, query, control } = fixture();
    const dispatch = start();
    await dispatch.tick();
    const entered = gate(), finish = gate();
    const job = dispatch.run('ws', 'document', async () => { entered.open(); await finish.waiting; });
    await entered.waiting;
    control.online = false;
    query.mockClear();
    expect(await dispatch.run('elsewhere', 'document', async () => {})).toBe(false);
    await vi.advanceTimersByTimeAsync(150_000);
    expect(query).toHaveBeenCalledTimes(5);
    for (const [sql, args] of query.mock.calls) {
      expect(sql).toContain('UPDATE dispatch_tasks SET expires=');
      expect(sql).toContain('workspace_id=$1 AND owner=$2 AND expires>now()');
      expect(args).toEqual(['ws', dispatch.instance, ['document']]);
    }
    finish.open();
    expect(await job).toBe(true);
    query.mockClear();
    await dispatch.tick();
    expect(query).not.toHaveBeenCalled();
    await dispatch.stop();
  });

  it('continues renewing work even while registration is backing off', async () => {
    const { start, query } = fixture();
    const dispatch = start();
    await dispatch.tick();
    const entered = gate(), finish = gate();
    const job = dispatch.run('ws', 'document', async () => { entered.open(); await finish.waiting; });
    await entered.waiting;
    const normal = query.getMockImplementation()!;
    query.mockClear().mockImplementation(async (sql, args) => {
      if (sql.includes('to_regclass')) throw Error('down');
      return normal(sql, args);
    });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(query.mock.calls.filter(([sql]) => sql.includes('SET expires='))).toHaveLength(4);
    expect(query.mock.calls.filter(([sql]) => sql.includes('to_regclass'))).toHaveLength(3);
    finish.open();
    await job;
    await dispatch.stop();
  });

  it('deduplicates claims before waiting for the database and stops if offline mid-registration', async () => {
    const { start, query, control } = fixture();
    const dispatch = start();
    await dispatch.tick();
    const entered = gate(), finish = gate(), run = vi.fn();
    query.mockClear().mockImplementationOnce(async () => {
      entered.open();
      await finish.waiting;
      return { rows: [{}] };
    });
    const first = dispatch.run('ws', 'document', run);
    await entered.waiting;
    const second = dispatch.run('ws', 'document', run);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(query).toHaveBeenCalledTimes(1);
    control.online = false;
    finish.open();
    expect(await Promise.all([first, second])).toEqual([false, false]);
    expect(run).not.toHaveBeenCalled();
    await dispatch.stop();
  });

  it('releases an acquired lease without starting a job if the exchange went offline on claim', async () => {
    const { start, query, control } = fixture();
    const normal = query.getMockImplementation()!;
    query.mockImplementation(async (sql, args) => {
      if (sql.startsWith('INSERT INTO dispatch_tasks')) control.online = false;
      return normal(sql, args);
    });
    const dispatch = start();
    await dispatch.tick();
    const job = vi.fn();
    expect(await dispatch.run('ws', 'document', job)).toBe(false);
    expect(job).not.toHaveBeenCalled();
    expect(query.mock.calls.at(-1)?.[0]).toContain("outcome='deferred'");
    await dispatch.stop();
  });
});
