import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { databasePoolOptions } from '../../../src/config/databaseBoot.js';
import { guardCheckedOutClients, isConnectionError } from '../../../src/db/connection.js';

describe('worker database timeouts', () => {
  it('bounds worker reads and idle transactions while leaving time for long model calls', () => {
    for (const env of [{}, { WORKER_EXCHANGE_TARGET: 'volcano-beijing' }]) {
      const options = databasePoolOptions({ ...env, MN_WORKER_ONLY: 'true' });
      expect(options).toMatchObject({
        connectionTimeoutMillis: 5000, statement_timeout: 25_000, query_timeout: 30_000,
        idle_in_transaction_session_timeout: 3_600_000,
      });
    }
  });

  it('does not impose these limits on APIs, replicas, or scripts', () => {
    for (const env of [{}, { MN_API_ONLY: 'true' }, { PIPELINE_HTTP_ONLY: 'true' }]) {
      const options = databasePoolOptions(env);
      expect(options).not.toHaveProperty('statement_timeout');
      expect(options).not.toHaveProperty('query_timeout');
      expect(options).not.toHaveProperty('idle_in_transaction_session_timeout');
    }
  });

  it('rejects invalid or unlimited worker connection waits', () => {
    for (const value of ['0', '-1', 'invalid', '10oops', '3600000']) {
      const options = databasePoolOptions({ MN_WORKER_ONLY: 'true', DB_CONNECT_TIMEOUT_MS: value });
      expect(options.connectionTimeoutMillis).toBeGreaterThan(0);
      expect(options.connectionTimeoutMillis).toBeLessThanOrEqual(10_000);
    }
    expect(databasePoolOptions({ MN_WORKER_ONLY: 'true', DB_CONNECT_TIMEOUT_MS: '7500' })
      .connectionTimeoutMillis).toBe(7500);
  });

  it('retires checked-out worker sessions on uncertain read timeouts without replaying statements', async () => {
    const timeout = Error('Query read timeout');
    expect(isConnectionError(timeout)).toBe(false);
    for (const bounded of [false, true]) {
      const pool = new EventEmitter();
      guardCheckedOutClients(pool, bounded);
      const client = Object.assign(new EventEmitter(), {
        query: vi.fn().mockRejectedValueOnce(Error('unique violation')).mockRejectedValueOnce(timeout),
        end: vi.fn().mockResolvedValue(undefined),
      });
      pool.emit('connect', client);
      await expect(client.query('INSERT')).rejects.toThrow('unique violation');
      expect(client.end).not.toHaveBeenCalled();
      await expect(client.query('COMMIT')).rejects.toBe(timeout);
      expect(client.end).toHaveBeenCalledTimes(bounded ? 1 : 0);
    }
  });
});
