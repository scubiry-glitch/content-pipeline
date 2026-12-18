import { describe, it, expect, vi, afterEach } from 'vitest';
import { parseKinds, exchangeTargetId, connectionArgs, schedulePump } from '../../../src/kernel/operations/exchangeRuntime.js';
import { bindExchangeTarget, getWorkerId, workerAcceptsModule } from '../../../src/modules/run-routing/index.js';
const host = vi.hoisted(() => vi.fn());
vi.mock('node:os', async importOriginal => ({ ...await importOriginal<typeof import('node:os')>(), hostname: host }));

afterEach(() => {vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers();});
describe('exchange runtime', () => {
  it('excludes vm46, non-meeting laptop work, partial art and unapproved kinds', () => {
    expect(() => exchangeTargetId('vm46')).toThrow();
    expect(() => parseKinds('laptop-worker','enrich')).toThrow();
    expect(() => parseKinds('volcano-beijing','art')).toThrow();
    expect(() => parseKinds('volcano-beijing','ceo')).toThrow();
    expect(() => parseKinds('volcano-beijing','')).toThrow();
    expect(parseKinds('volcano-beijing','enrich,art,infographic,meeting')).toHaveLength(4);
  });
  it('uses only short, strictly authenticated connections with no forwards', () => {
    const args = connectionArgs('laptop-worker','worker','/safe/key');
    expect(args).toContain('StrictHostKeyChecking=yes');
    expect(args).toContain('ClearAllForwardings=yes');
    expect(args).toContain('ControlMaster=no');
    expect(args).toContain('root@14.103.101.18');
    expect(args.join(' ')).not.toMatch(/vm46|15432|15433/);
  });
  it('backs off after failure and never overlaps a pending cycle', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const tick = vi.fn().mockImplementationOnce(() => new Promise<void>(r => {release = r;}))
      .mockRejectedValue(Error('transport'));
    const stop = schedulePump({ tick, busy: () => true });
    await vi.advanceTimersByTimeAsync(60000);
    expect(tick).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(60000);
    expect(tick.mock.calls.length).toBeLessThan(10);
    stop();
  });
  it('binds a logical remote only on the validated Mini and closes on loss of signed heartbeat', async () => {
    vi.stubEnv('WORKER_ID','local-mac');
    host.mockReturnValue('other.invalid');
    expect(() => bindExchangeTarget('laptop-worker', () => true)).toThrow();
    vi.restoreAllMocks();
    host.mockReturnValue('OZdeMac-Mini.local');
    let online = false;
    const unbind = bindExchangeTarget('laptop-worker', () => online);
    try {
      expect(getWorkerId()).toBe('laptop-worker');
      expect(workerAcceptsModule('mn')).toBe(false);
      online = true;
      expect(workerAcceptsModule('mn')).toBe(true);
      expect(workerAcceptsModule('ceo')).toBe(false);
      expect(() => bindExchangeTarget('volcano-beijing',() => true)).toThrow();
    } finally { unbind(); }
  });
});
