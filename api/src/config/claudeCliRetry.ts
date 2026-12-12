// config/claudeCliRetry.ts — claude-cli 网关 429/529 退避重试参数（集中读环境变量，见 ADR-007 §1.1 棘轮）
//
// 背景（P3，2026-12-12）：bella 网关 429（rate_limit_error code 1302）曾让 Stage 1 整段失败。
// claude-cli provider 原本只做"同输入重试一次"，对分钟级限流窗口不够；改为指数退避重试。

export interface ClaudeCliRetrySettings {
  /** 每个（主/备）模型的最大退避重试次数 */
  retries: number;
  /** 退避基数 ms：第 n 次重试等待 backoffMs × 3^(n-1) */
  backoffMs: number;
  /** 单次等待上限 ms */
  capMs: number;
}

const DEFAULTS: ClaudeCliRetrySettings = { retries: 2, backoffMs: 20_000, capMs: 120_000 };
const MAX_RETRIES = 5;

/** MN_CLI_429_RETRIES（默认 2，范围 0..5）+ MN_CLI_429_BACKOFF_MS（默认 20000） */
export function claudeCli429RetrySettings(env: NodeJS.ProcessEnv = process.env): ClaudeCliRetrySettings {
  const n = Number(env.MN_CLI_429_RETRIES);
  const retries = Number.isFinite(n) ? Math.min(MAX_RETRIES, Math.max(0, Math.floor(n))) : DEFAULTS.retries;
  const b = Number(env.MN_CLI_429_BACKOFF_MS);
  const backoffMs = Number.isFinite(b) && b >= 0 ? b : DEFAULTS.backoffMs;
  return { retries, backoffMs, capMs: DEFAULTS.capMs };
}
