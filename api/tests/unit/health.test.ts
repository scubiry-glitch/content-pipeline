import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkHealth, closePool, withRetry } from '../../src/db/pool.js';

const pg = vi.hoisted(() => ({
  connect: vi.fn(),
  query: vi.fn(),
  release: vi.fn(),
  end: vi.fn(),
}));

vi.mock('pg', () => ({
  Pool: class {
    on() {}
    connect = pg.connect;
    end = pg.end;
  },
}));

vi.mock('../../src/db/config.js', () => ({
  config: {
    database: {
      host: 'localhost', port: 5432, name: 'test', user: 'test', password: 'test',
    },
    pool: { min: 0, max: 5, idleTimeout: 1000, timeout: 1000 },
  },
}));

beforeEach(() => {
  vi.resetAllMocks();
  pg.connect.mockResolvedValue({ query: pg.query, release: pg.release });
});

describe('Database Health', () => {
  it('runs the health query, measures latency, and releases the client', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(1100);
    try {
      await expect(checkHealth()).resolves.toEqual({ healthy: true, latency: 100 });
      expect(pg.query).toHaveBeenCalledWith('SELECT 1 as health_check, now() as server_time');
      expect(pg.release).toHaveBeenCalledOnce();
    } finally {
      clock.mockRestore();
    }
  });

  it('reports an unhealthy pool when it cannot acquire a client', async () => {
    pg.connect.mockRejectedValueOnce(new Error('Connection unavailable'));

    await expect(checkHealth()).resolves.toMatchObject({ healthy: false });
    expect(pg.query).not.toHaveBeenCalled();
    expect(pg.release).not.toHaveBeenCalled();
  });

  it('reports a failed query and releases the acquired client', async () => {
    pg.query.mockRejectedValueOnce(new Error('Health query failed'));

    await expect(checkHealth()).resolves.toMatchObject({ healthy: false });
    expect(pg.release).toHaveBeenCalledOnce();
  });
});

describe('Connection Pool', () => {
  it('retries a failed operation', async () => {
    const operation = vi.fn()
      .mockRejectedValueOnce(new Error('Temporary error'))
      .mockResolvedValueOnce('success');

    await expect(withRetry(operation)).resolves.toBe('success');
    expect(operation).toHaveBeenCalledTimes(2);
  });

  it('closes the pool', async () => {
    await closePool();
    expect(pg.end).toHaveBeenCalledOnce();
  });
});
