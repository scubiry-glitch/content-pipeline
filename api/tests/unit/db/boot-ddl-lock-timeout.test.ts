/**
 * 启动迁移的 lock_timeout 包装：拿不到锁时放弃（不在锁队列里堵住其它查询），稍后重试；超出总预算才报错
 */
import { describe, it, expect } from 'vitest';
import { withBootLockTimeout } from '../../../src/db/bootDdl.js';

const lockErr = () => Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });

describe('withBootLockTimeout', () => {
  it('每条迁移前加 SET LOCAL lock_timeout', async () => {
    const seen: string[] = [];
    const run = withBootLockTimeout(async (sql: string) => { seen.push(sql); return {}; }, { lockTimeoutMs: 3000 });
    await run('ALTER TABLE mn_runs ADD COLUMN IF NOT EXISTS x int;');
    expect(seen[0].startsWith("SET LOCAL lock_timeout = '3000ms';")).toBe(true);
    expect(seen[0]).toContain('ALTER TABLE mn_runs');
  });

  it('锁超时会重试，成功即返回', async () => {
    let n = 0;
    const run = withBootLockTimeout(async () => { n += 1; if (n < 3) throw lockErr(); return 'ok'; }, { lockTimeoutMs: 100, retryDelayMs: 1, maxWaitMs: 10_000 });
    await expect(run('x')).resolves.toBe('ok');
    expect(n).toBe(3);
  });

  it('超出总预算：跳过该迁移（幂等、此前已应用）让 API 起来，而不是退出进程；其它错误不重试直接抛', async () => {
    const skipped: string[] = [];
    const run = withBootLockTimeout(async () => { throw lockErr(); }, { lockTimeoutMs: 100, retryDelayMs: 1, maxWaitMs: 5, onSkip: (sql) => skipped.push(sql) });
    await expect(run('ALTER TABLE mn_runs ADD COLUMN IF NOT EXISTS y int')).resolves.toBeUndefined();
    expect(skipped).toEqual(['ALTER TABLE mn_runs ADD COLUMN IF NOT EXISTS y int']);
    let m = 0;
    const run2 = withBootLockTimeout(async () => { m += 1; throw Object.assign(new Error('syntax'), { code: '42601' }); }, { retryDelayMs: 1 });
    await expect(run2('x')).rejects.toMatchObject({ code: '42601' });
    expect(m).toBe(1);
  });

  it('预算是整次启动共用的：用完后，后续迁移拿不到锁只试一次就跳过', async () => {
    let calls = 0;
    const skipped: string[] = [];
    const run = withBootLockTimeout(async () => { calls += 1; throw lockErr(); }, { lockTimeoutMs: 100, retryDelayMs: 1, maxWaitMs: 5, onSkip: (s) => skipped.push(s) });
    await run('a');
    const before = calls;
    await run('b');
    await run('c');
    expect(calls - before).toBe(2);
    expect(skipped).toEqual(['a', 'b', 'c']);
  });
});
