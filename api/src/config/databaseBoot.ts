// Release snapshots share the primary API's database. MN_API_ONLY alone also
// describes a development API that still owns jobs, so require explicit opt-in.
export function isHttpReplica(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PIPELINE_HTTP_ONLY === 'true' && env.MN_WORKER_ONLY !== 'true';
}

export function databaseBootMode(workerOnly: boolean, env: NodeJS.ProcessEnv = process.env) {
  if (!workerOnly && isHttpReplica(env)) return 'connect';
  if (workerOnly && env.MN_WORKER_SKIP_BOOT_DDL === 'true') return 'connect';
  return env.DB_AUTO_MIGRATE === 'true' ? 'migrate' : 'modules';
}

export function databasePoolOptions(env: NodeJS.ProcessEnv = process.env) {
  const replica = isHttpReplica(env);
  const worker = env.MN_WORKER_ONLY === 'true';
  const wait = Number(env.DB_CONNECT_TIMEOUT_MS);
  const max = Number(env.DB_POOL_MAX);
  const idle = Number(env.DB_IDLE_TIMEOUT_MS || '10000');
  const poolSize = Number.isSafeInteger(max) && max > 0 ? max : 10;
  const idleMs = Number.isSafeInteger(idle) && idle >= 0 ? idle : 10_000;
  return {
    max: replica ? Math.min(poolSize, 4) : poolSize,
    idleTimeoutMillis: replica ? Math.min(idleMs || 5000, 5000) : idleMs,
    connectionTimeoutMillis: worker
      ? (Number.isSafeInteger(wait) && wait > 0 ? Math.min(wait, 10_000) : 5000)
      : parseInt(env.DB_CONNECT_TIMEOUT_MS || '5000', 10),
    // 限制单次 SQL 与断链读等待。LLM 调用常在两条 SQL 之间，事务空闲预算单独保留。
    ...(worker ? {
      statement_timeout: 25_000,
      query_timeout: 30_000,
      idle_in_transaction_session_timeout: 3_600_000,
    } : {}),
    keepAlive: true,
    keepAliveInitialDelayMillis: 5000,
    ...(replica ? { application_name: 'pipeline-http:' + (/^\d{1,5}$/.test(env.PORT ?? '') ? env.PORT : 'default') } : {}),
  };
}
