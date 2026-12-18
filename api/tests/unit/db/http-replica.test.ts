import { describe, expect, it } from 'vitest';
import { databaseBootMode, databasePoolOptions, isHttpReplica } from '../../../src/config/databaseBoot.js';

const replica = { PIPELINE_HTTP_ONLY: 'true', PORT: '3091' };

describe('HTTP release process', () => {
  it('probes the database without boot DDL and releases its small pool when idle', () => {
    expect(isHttpReplica(replica)).toBe(true);
    expect(databaseBootMode(false, { ...replica, DB_AUTO_MIGRATE: 'true' })).toBe('connect');
    expect(databasePoolOptions(replica)).toMatchObject({
      max: 4, idleTimeoutMillis: 5000, application_name: 'pipeline-http:3091',
    });
  });
  it('honours a tighter pool limit, caps larger or invalid settings', () => {
    for (const [value, expected] of [['2', 2], ['16', 4], ['invalid', 4], ['0', 4]] as const) {
      expect(databasePoolOptions({ ...replica, DB_POOL_MAX: value }).max).toEqual(expected);
    }
    expect(databasePoolOptions({ ...replica, DB_IDLE_TIMEOUT_MS: '1500' }).idleTimeoutMillis).toBe(1500);
  });
  it('keeps the main API, the dev API and workers on their existing pool and startup path', () => {
    for (const env of [{}, { MN_API_ONLY: 'true' }, { ...replica, MN_WORKER_ONLY: 'true' }]) {
      expect(isHttpReplica(env)).toBe(false);
      expect(databasePoolOptions(env)).toMatchObject({ max: 10, idleTimeoutMillis: 10000 });
      expect(databasePoolOptions({ ...env, DB_POOL_MAX: '12', DB_IDLE_TIMEOUT_MS: '0' }))
        .toMatchObject({ max: 12, idleTimeoutMillis: 0 });
    }
  });
});
