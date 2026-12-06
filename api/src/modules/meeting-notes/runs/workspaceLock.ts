// runs/workspaceLock.ts — 进程内按 key（workspace）串行的优先级锁（ADR-005 §7.2 / G2.3）
//
// 用途：staged 模式的 Stage 2（跨会议对齐）必须按 workspace 串行、按 meeting_date 升序执行；
// Stage 0 / 1 / 1.5 / 3 / 4 / 5 仍然随 RunQueue 并发。所以锁加在 Stage 2 这一段上，
// 而不是给整个 run 加锁（那样会把单篇抽取也串行化）。
//
// - 同一 key 同时只有一个持有者；不同 key 互不影响
// - 等待者按 priority 升序获得锁（传会议日期的毫秒数 → 日期早的先对齐），同优先级先来先得；
//   priority 非有限数视为 +∞（排在最后）
// - fn 抛错也会释放锁
//
// 局限：只在单进程内有效（与 RunQueue 一致）；多 worker 部署时需要换成 DB advisory lock。

interface Waiter {
  priority: number;
  seq: number;
  resolve: () => void;
}

export class WorkspaceLock {
  private held = new Set<string>();
  private waiters = new Map<string, Waiter[]>();
  private seq = 0;

  async run<T>(key: string, priority: number, fn: () => Promise<T>): Promise<T> {
    await this.acquire(key, priority);
    try {
      return await fn();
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
