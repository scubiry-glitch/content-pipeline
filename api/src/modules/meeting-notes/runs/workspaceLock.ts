// runs/workspaceLock.ts — 按 key（workspace）串行的优先级锁（ADR-005 §7.2 / ADR-006 P0.5）
//
// - 进程内：按 priority（会议日期毫秒数）升序排队，同优先级先来先得；不同 key 互不影响。
// - 跨进程（配置 pool 后）：在持有进程内锁期间叠加 PostgreSQL `pg_advisory_xact_lock(hashtext('mn:' || key))`，
//   保证多 worker / API 进程并发时同一 workspace 严格互斥；进程崩溃或 fn 抛错均自动释放事务锁。
// - 未传 pool 时退化为纯进程内锁，兼容所有无库单测。

import type { OutboxPool } from '../../../kernel/events/types.js';

interface Waiter {
  priority: number;
  seq: number;
  resolve: () => void;
}

export interface WorkspaceLockOptions {
  /** 可选 Postgres 连接池（或懒加载 getter）；提供时启用 pg_advisory_xact_lock 跨进程互斥 */
  pool?: OutboxPool | (() => OutboxPool | null) | null;
  /** advisory lock 命名空间前缀，默认 'mn:'（对齐 ADR-006 §4 预设决定） */
  lockPrefix?: string;
}

export class WorkspaceLock {
  private held = new Set<string>();
  private waiters = new Map<string, Waiter[]>();
  private seq = 0;
  private poolProvider: () => OutboxPool | null;
  private readonly lockPrefix: string;

  constructor(options?: WorkspaceLockOptions) {
    this.lockPrefix = options?.lockPrefix ?? 'mn:';
    this.poolProvider =
      typeof options?.pool === 'function'
        ? options.pool
        : () => options?.pool ?? null;
  }

  /** 运行时注入或替换连接池（传 null 关闭跨进程锁） */
  setPool(pool: OutboxPool | (() => OutboxPool | null) | null): void {
    this.poolProvider = typeof pool === 'function' ? pool : () => pool;
  }

  async run<T>(key: string, priority: number, fn: () => Promise<T>): Promise<T> {
    await this.acquire(key, priority);
    try {
      const pool = this.resolvePool();
      if (!pool) {
        return await fn();
      }
      return await this.runWithAdvisoryLock(pool, key, fn);
    } finally {
      this.release(key);
    }
  }

  isLocked(key: string): boolean {
    return this.held.has(key);
  }

  pending(key: string): number {
    return this.waiters.get(key)?.length ?? 0;
  }

  private resolvePool(): OutboxPool | null {
    try {
      return this.poolProvider();
    } catch {
      return null;
    }
  }

  private async runWithAdvisoryLock<T>(
    pool: OutboxPool,
    key: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const client = await pool.connect();
    const lockKey = `${this.lockPrefix}${key}`;
    let inTx = false;
    try {
      await client.query('BEGIN');
      inTx = true;
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [lockKey]);
      const result = await fn();
      await client.query('COMMIT');
      inTx = false;
      return result;
    } catch (err) {
      if (inTx) {
        try {
          await client.query('ROLLBACK');
        } catch {
          /* ignore */
        }
      }
      throw err;
    } finally {
      client.release();
    }
  }

  private acquire(key: string, priority: number): Promise<void> {
    if (!this.held.has(key)) {
      this.held.add(key);
      return Promise.resolve();
    }
    const p = Number.isFinite(priority) ? priority : Number.POSITIVE_INFINITY;
    return new Promise<void>((resolve) => {
      const list = this.waiters.get(key) ?? [];
      list.push({ priority: p, seq: this.seq++, resolve });
      list.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
      this.waiters.set(key, list);
    });
  }

  private release(key: string): void {
    const list = this.waiters.get(key);
    const next = list?.shift();
    if (list && list.length === 0) this.waiters.delete(key);
    if (next) {
      // 锁直接交给下一个等待者（held 保持）
      next.resolve();
    } else {
      this.held.delete(key);
    }
  }
}
