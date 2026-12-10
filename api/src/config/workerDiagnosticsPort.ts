/**
 * MN_WORKER_ONLY 进程的本机诊断服务端口（配置在 src/config/ 读，与 startupCheck 同类）
 *
 * 端口只认 MN_WORKER_DIAG_PORT（默认 3100），**不沿用 PORT**——PORT 是 API 的端口。
 *
 * 2026-12-10 生产事故：worker 与 API 在同一台机器运行，诊断服务按 PORT 监听 127.0.0.1:3000，
 * 比 API 的 *:3000 更具体，于是发往本机回环地址的 API 请求全部落到诊断服务。诊断服务只有
 * /health 和一个诊断地址，前端服务转发到 127.0.0.1:3000 的 /api/* 因此约一小时全部 404，
 * 而两个进程看起来都正常。
 *
 * 新代码读配置请放在 src/config/ 下（process.env 读取点有棘轮，见 tests/unit/architecture/ratchets.test.ts）。
 */
export const DEFAULT_WORKER_DIAGNOSTICS_PORT = 3100;

export interface WorkerDiagnosticsPortResolution {
  /** 最终采用的诊断服务端口 */
  port: number;
  /** env = MN_WORKER_DIAG_PORT 显式指定；default = 未设置或设置非法 */
  source: 'env' | 'default';
  /** 需要显示在启动日志里的问题；空数组表示配置正常 */
  warnings: string[];
}

/** 只接受十进制整数字符串（不接受 12abc / 3e3 / 12.5），范围 1..65535；空白或非法 → null */
function parsePort(raw: string | undefined): number | null {
  const s = raw?.trim() ?? '';
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

export function resolveWorkerDiagnosticsPort(env: NodeJS.ProcessEnv = process.env): WorkerDiagnosticsPortResolution {
  const warnings: string[] = [];
  const explicit = parsePort(env.MN_WORKER_DIAG_PORT);
  if (env.MN_WORKER_DIAG_PORT?.trim() && explicit === null) {
    warnings.push(
      `MN_WORKER_DIAG_PORT=${JSON.stringify(env.MN_WORKER_DIAG_PORT.trim())} 不是 1..65535 的整数，诊断服务改用默认端口 ${DEFAULT_WORKER_DIAGNOSTICS_PORT}`,
    );
  }
  const port = explicit ?? DEFAULT_WORKER_DIAGNOSTICS_PORT;
  // 显式配成与 API 端口相同：仍照做，但把后果说清楚，不再静默。
  if (explicit !== null && parsePort(env.PORT) === explicit) {
    warnings.push(
      `MN_WORKER_DIAG_PORT=${port} 与 API 端口（PORT）相同：API 与 worker 在同一台机器上运行时，127.0.0.1 上的 API 请求会被诊断服务截走，请换一个端口`,
    );
  }
  return { port, source: explicit === null ? 'default' : 'env', warnings };
}
