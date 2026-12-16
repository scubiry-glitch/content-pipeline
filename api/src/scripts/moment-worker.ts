import type { Dispatch } from '../kernel/operations/dispatch.js';
import { basename } from 'node:path';
import pg, { type Pool } from 'pg';
import { standaloneMode } from '../config/momentWorker.js';
import { sourceMomentJob } from '../jobs/registry.js';
import type { MomentTransaction } from '../modules/content-library/moments/worker.js';

function workspaceTransaction(pool: Pool): MomentTransaction {
  return async (workspaceId, run) => {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(workspaceId)) throw Error('工作区格式无效');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceId]);
      const result = await run(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  };
}

type Log = (message: string) => void;

export async function startStandalone(env: NodeJS.ProcessEnv, log: Log, dispatch?: Dispatch) {
  const mode = standaloneMode(env);
  if (mode.kind === 'waiting') {
    if (dispatch) throw Error('北京信笺缺少专用数据库配置');
    log('[source-moments] 等待专用数据库配置，配置后需重启');
    const timer = setInterval(() => log('[source-moments] 等待配置'), 3600000);
    return () => clearInterval(timer);
  }
  const { startMomentWorker } = await import('../modules/content-library/moments/worker.js');
  const pool = new pg.Pool({
    connectionString: mode.connectionString, max: 2, connectionTimeoutMillis: 10000,
    application_name: 'source-moments',
    // 经跨境隧道连库：隧道重连时发出的查询会挂在断开的连接上永远等不到回复，整个小笺循环随之停摆。
    // 开 TCP keepalive 并给单条查询设上限，超时即报错，本轮失败、下轮照常。
    keepAlive: true, keepAliveInitialDelayMillis: 10000,
    query_timeout: 300000, statement_timeout: 300000,
  });
  pool.on('error', () => log('[source-moments] 数据库连接中断'));
  try {
    const { MOMENTS_DATABASE_URL, MOMENTS_DATABASE_URL_FILE, ...workerEnv } = env;
    const task = startMomentWorker({
      query: (sql, params) => pool.query(sql, params),
      withWorkspaceTx: workspaceTransaction(pool), env: workerEnv, log, keepAlive: true, ...(dispatch ? {dispatch} : {}),
    });
    log('[source-moments] 独立数据库模式已启动');
    return async () => {
      try { await task.stop(); } finally { await pool.end(); }
    };
  } catch (error) {
    await pool.end();
    throw error;
  }
}

export async function startMomentProcess(env: NodeJS.ProcessEnv, log: Log) {
  let close!: () => void | Promise<void>;
  await sourceMomentJob.start({ standalone: async () => { close = await startStandalone(env, log); } }, env);
  let done: Promise<void> | undefined;
  return { stop: () => done ??= Promise.resolve().then(close) };
}

if (/^moment-worker\.(ts|[cm]?js)$/.test(basename(process.argv[1] ?? ''))) {
  const task = startMomentProcess(process.env, console.log);
  const stop = () => task.then(runner => runner.stop()).catch(() => { process.exitCode = 1; });
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  task.catch(() => {
    console.error('[source-moments] 启动失败，请检查身份、主机绑定、连接方式和配置');
    process.exitCode = 1;
  });
}
