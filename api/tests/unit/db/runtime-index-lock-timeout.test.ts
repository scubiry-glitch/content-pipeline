/**
 * 启动时的"补索引"DDL 必须带 lock_timeout：
 * 别的会话（如笔记本 worker 的长事务）持有表锁时，跳过该索引，而不是让整个 API 排队挂死。
 */
import { describe, it, expect } from 'vitest';
import { runIndexDdlWithLockTimeout } from '../../../src/db/connection.js';

function fakeClient(failOn: RegExp | null = null) {
  const sqls: string[] = [];
  let released = false;
  return {
    sqls,
    get released() { return released; },
    query: async (sql: string) => {
      sqls.push(sql);
      if (failOn && failOn.test(sql)) {
        const e: any = new Error('canceling statement due to lock timeout');
        e.code = '55P03';
        throw e;
      }
      return { rows: [] };
    },
    release: () => { released = true; },
  };
}

describe('runIndexDdlWithLockTimeout', () => {
  it('先设置 lock_timeout，再逐条执行，最后复位并归还连接', async () => {
    const c = fakeClient();
    const res = await runIndexDdlWithLockTimeout(c as any, ['CREATE INDEX IF NOT EXISTS a ON t(x)', 'CREATE INDEX IF NOT EXISTS b ON t(y)'], 3000);
    expect(c.sqls[0]).toMatch(/SET lock_timeout = '3000ms'/);
    expect(c.sqls.slice(1, 3)).toEqual(['CREATE INDEX IF NOT EXISTS a ON t(x)', 'CREATE INDEX IF NOT EXISTS b ON t(y)']);
    expect(c.sqls[c.sqls.length - 1]).toMatch(/RESET lock_timeout/);
    expect(c.released).toBe(true);
    expect(res).toEqual({ applied: 2, skipped: [] });
  });

  it('某条拿不到锁时跳过并继续，不抛错', async () => {
    const c = fakeClient(/ON mn_runs/);
    const res = await runIndexDdlWithLockTimeout(c as any, ['CREATE INDEX IF NOT EXISTS r ON mn_runs(a)', 'CREATE INDEX IF NOT EXISTS s ON t(b)'], 3000);
    expect(res.applied).toBe(1);
    expect(res.skipped).toEqual(['CREATE INDEX IF NOT EXISTS r ON mn_runs(a)']);
    expect(c.released).toBe(true);
  });
});
