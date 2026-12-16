import { assertMacIdentity } from '../modules/run-routing/index.js';
/**
 * 启动时的关键配置校验（ADR-007 G4.1 收窄版）
 *
 * - 数据库：DATABASE_URL 与 DB_HOST 都没有 → 拒绝启动。此前会照常起来，然后每个碰库的请求都失败。
 * - LLM：只打印哪些 provider 配了 key，不拦。7 个 provider 按需配置是常态，worker 走 CLI 也可以一个 key 都没有。
 * - 认证：会话存在库里（auth_sessions），代码里没有认证密钥类环境变量，无需校验。
 *
 * 新代码读配置请放在 src/config/ 下（process.env 读取点有棘轮，见 tests/unit/architecture/ratchets.test.ts）。
 */
const LLM_KEYS = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_API_KEY', 'OPENAI_API_KEY', 'KIMI_API_KEY',
  'SILICONFLOW_API_KEY', 'VOLCANO_API_KEY', 'DEEPSEEK_API_KEY', 'ZHIPU_API_KEY', 'LLM_API_TOKEN',
] as const;

export interface StartupConfigReport {
  db: 'url' | 'host';
  llmKeys: string[];
}

export class MissingConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MissingConfigError';
  }
}

export function checkStartupConfig(env: NodeJS.ProcessEnv = process.env): StartupConfigReport {
  if (env.WORKER_ID) assertMacIdentity(env.WORKER_ID.trim());
  const db = env.DATABASE_URL ? 'url' : env.DB_HOST ? 'host' : null;
  if (!db) {
    throw new MissingConfigError('缺数据库配置：DATABASE_URL 与 DB_HOST 都没有设置。检查 api/.env 是否存在、是否从 api/ 目录启动。');
  }
  return { db, llmKeys: LLM_KEYS.filter((k) => Boolean(env[k])) };
}

/** 打印脱敏摘要（只列变量名，不打值） */
export function logStartupConfig(r: StartupConfigReport, log: Pick<Console, 'log'> = console): void {
  log.log(`[config] 数据库：${r.db === 'url' ? 'DATABASE_URL' : 'DB_HOST'}；LLM key：${r.llmKeys.join(', ') || '无（仅 CLI 通道可用）'}`);
}
