// db/bootDdl.ts — 启动迁移的锁等待保护
//
// Why: API 每次启动都会重跑 meeting-notes / CEO / 内容库的幂等迁移（ALTER TABLE … IF NOT EXISTS 等）。
//      这些 DDL 需要表级锁；若笔记本 worker 等会话正持有长事务，DDL 会无限等待，
//      而它在锁队列里会挡住之后所有对该表的读写 → 连接池占满 → 整个 API 挂死（2026-12-08 实际发生）。
// 做法：每个迁移文件前加 SET LOCAL lock_timeout（多语句字符串是一个隐式事务，SET LOCAL 只作用于本次），
//      拿不到锁就整体回滚、让出队列，稍后重试；超出总预算则跳过该文件并大声告警，让 API 先起来
//      （这些迁移都是幂等的、此前启动已应用过；不能因为别人的长事务让 API 不可用或退出）。

export interface BootLockOptions {
  lockTimeoutMs?: number;
  retryDelayMs?: number;
  maxWaitMs?: number;
  /** 超出预算跳过某个迁移时回调（默认 console.error） */
  onSkip?: (sql: string) => void;
}

const LOCK_NOT_AVAILABLE = '55P03';

export function withBootLockTimeout<T>(
  runSql: (sql: string) => Promise<T>,
  opts: BootLockOptions = {},
): (sql: string) => Promise<T | undefined> {
  const lockTimeoutMs = Math.max(100, Math.floor(opts.lockTimeoutMs ?? Number(process.env.DB_BOOT_DDL_LOCK_TIMEOUT_MS || 3000)));
  const retryDelayMs = opts.retryDelayMs ?? 2000;
  const maxWaitMs = opts.maxWaitMs ?? Number(process.env.DB_BOOT_DDL_MAX_WAIT_MS || 30_000);
  const onSkip = opts.onSkip ?? ((sql: string) => {
    const head = sql.split('\n').find((l) => l.trim() && !l.startsWith('SET LOCAL')) ?? '';
    console.error(`[DB] ⚠️ 启动迁移因表锁被占用 ${Math.round(maxWaitMs / 1000)}s 而跳过（幂等迁移，此前已应用；如为新迁移请在空闲时重启）：${head.slice(0, 120)}`);
  });
  // 整次启动共用的等待预算：用完后，后续迁移拿不到锁只试一次就跳过
  let spentMs = 0;
  return async (sql: string) => {
    const started = Date.now();
    let attempt = 0;
    for (;;) {
      attempt += 1;
      try {
        return await runSql(`SET LOCAL lock_timeout = '${lockTimeoutMs}ms';\n${sql}`);
      } catch (e: any) {
        if (e?.code !== LOCK_NOT_AVAILABLE) throw e;
        if (spentMs + (Date.now() - started) >= maxWaitMs) {
          spentMs += Date.now() - started;
          onSkip(sql);
          return undefined;
        }
        if (attempt === 1 || attempt % 10 === 0) {
          console.warn(`[DB] 启动迁移等待表锁（第 ${attempt} 次重试，已 ${Math.round((Date.now() - started) / 1000)}s）：其它会话持有长事务`);
        }
        await new Promise((r) => setTimeout(r, retryDelayMs));
      }
    }
  };
}
