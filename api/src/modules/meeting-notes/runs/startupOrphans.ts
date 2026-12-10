// runs/startupOrphans.ts — 启动孤儿判定（纯逻辑）：候选的 running 行里，哪些的原执行进程确认已经不在。
// API 与 worker 在同一台机器上各是一个进程：API 重启时，worker 正在执行的 run 同样满足「本机 + 开始超过 30 秒」，
// 只看开始时间会把它们误标成失败。领任务时会写入 metadata.apiPid（见 runEngine.executeClaimed），据此核实进程是否还在。

/** pid 是否还活着。process.kill(pid, 0) 不发信号，只做存在性检查；EPERM 表示进程存在，只是不归当前用户管。 */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface StartupOrphanRow {
  id: string;
  /** 领任务时写入的执行进程号（metadata.apiPid）；旧 run 可能没有 */
  apiPid: string | null;
}

/**
 * 返回可以标为失败的行 id。
 * - 没记 apiPid（或不是正整数）的旧行：无从核实，按原规则照收。
 * - apiPid 还活着：同机另一个进程仍在执行，不收，留给心跳超时的常规回收。
 * - apiPid 已不在：上一代进程留下的孤儿，照收。
 * 进程号可能被别的新进程复用，此时会被当成「还活着」而不收；这种行最终由心跳超时回收，只是慢一些，不会误标。
 */
export function reapableOrphans(
  rows: ReadonlyArray<StartupOrphanRow>,
  isAlive: (pid: number) => boolean = isPidAlive,
): string[] {
  return rows
    .filter((row) => {
      const pid = Number(row.apiPid);
      if (!Number.isInteger(pid) || pid <= 0) return true;
      return !isAlive(pid);
    })
    .map((row) => row.id);
}
