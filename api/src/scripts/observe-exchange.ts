// A bounded, resumable local sampler. No raw run ids, prompts, credentials or response data.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Client } from 'pg';
import { runtimeCommit } from '../kernel/operations/workerVersion.js';
import { observe } from './exchangeObservation.js';
import { exchangeTargetId } from '../kernel/operations/exchangeRuntime.js';

async function main() {
  process.umask(0o077);
  const env = process.env;
  const root = env.EXCHANGE_STATE!;
  const node = exchangeTargetId(env.WORKER_EXCHANGE_TARGET);
  if (env.DB_HOST !== '127.0.0.1') throw Error();
  const start = join(root,'observe-start');
  const path = join(root,'observations.jsonl');
  if (!existsSync(start)) writeFileSync(start,Date.now().toString(),{flag:'wx'});
  const until = Number(readFileSync(start,'utf8')) + 72 * 3600_000;
  if (!Number.isSafeInteger(until)) throw Error();
  while (Date.now() < until) {
    const at = Date.now();
    const db = new Client({
      host:env.DB_HOST,port:Number(env.DB_PORT),database:env.DB_NAME,user:env.DB_USER,password:env.DB_PASSWORD,
      application_name:'exchange-observation', statement_timeout:8000,query_timeout:10000,connectionTimeoutMillis:5000,
      options:'-c default_transaction_read_only=on',
    });
    db.on('error', () => {});
    try {
      await db.connect();
      const r = await db.query(
        "SELECT $1::text AS worker,(SELECT count(*)::int FROM workspaces) AS workspaces, " +
        "count(*) FILTER(WHERE split_part(build,'/',1)=$3 AND NOT paused)::int AS registered, " +
        "bool_and(features @> $2::text[] AND features <@ $2::text[]) AS expected, " +
        "min(free) AS free,ceil(extract(epoch FROM now()-min(heartbeat)))::int AS age " +
        "FROM dispatch_workers WHERE worker=$1",[node,env.EXCHANGE_KINDS!.split(','),runtimeCommit()]);
      const runs = await db.query(
        "SELECT count(*) FILTER(WHERE state='running')::int AS running, " +
        "count(*) FILTER(WHERE state='queued' AND created_at<now()-interval '30 minutes')::int AS overdue, " +
        "count(*) FILTER(WHERE state='running' AND coalesce(last_heartbeat_at,started_at)<now()-interval '2 minutes')::int AS stale " +
        "FROM mn_runs WHERE module='mn' AND target_worker=$1 AND state IN ('running','queued')",[node]);
      let state = null;
      try { state = JSON.parse(readFileSync(join(root,'status.json'),'utf8')); } catch {}
      const record = {at,...observe(at,r.rows[0],state),...runs.rows[0]};
      appendFileSync(path, JSON.stringify(record)+'\n');
    } catch { appendFileSync(path,JSON.stringify({at,alerts:['observation-failed']})+'\n'); }
    finally { await db.end().catch(() => {}); }
    if (process.argv.includes('--once')) return;
    await wait(Math.max(1, Math.min(until,at+60_000)-Date.now()));
  }
}
main().catch(() => { process.exitCode=1; });
