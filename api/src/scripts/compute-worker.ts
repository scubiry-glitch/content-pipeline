// Standalone build. No application boot, dotenv, migrations, listeners or PostgreSQL client.
import { accessSync, constants, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { channelFor, createExecutor, relay, type Kind, type Transport } from '../kernel/operations/computeExchange.js';
import { exchangeTargetId, parseKinds, schedulePump, sshTransport } from '../kernel/operations/exchangeRuntime.js';
import { readBellaMaster } from '../kernel/operations/bellaVault.js';
import { computeContentTask, contentCapabilities } from '../modules/content-library/remoteCompute.js';
import { executeMeetingComputation } from '../providers/meetingComputation.js';
import { bellaClaudeWrapper } from '../config/modelSlots.js';
import { bundledCommit } from '../config/workerVersion.js';

function main() {
  process.umask(0o077);
  const env = process.env;
  const target = exchangeTargetId(env.WORKER_EXCHANGE_TARGET);
  const kinds = parseKinds(target,env.EXCHANGE_KINDS);
  const home = __dirname;
  if (Object.keys(env).some(k => /^(DB_|PGHOST|PGUSER|PGPASSWORD|PGPORT|PGDATABASE|DATABASE_URL|MOMENTS_DATABASE_URL)/.test(k))) {
    throw Error('unexpected database settings');
  }
  const channel = channelFor(target,readBellaMaster(join(home,'channel.key')));
  const available: Kind[] = target === 'laptop-worker' ? [] : contentCapabilities(env);
  if (kinds.includes('meeting')) {
    accessSync(bellaClaudeWrapper(env) ?? '',constants.X_OK);
    readBellaMaster(env.MN_BELLA_KEY_FILE ?? '').fill(0);
    available.push('meeting');
  }
  if (kinds.some(kind => !available.includes(kind))) throw Error('missing capability');
  const local = target === 'volcano-beijing';
  const send: Transport = local ? async msg => relay(join(home,'mail',target),msg) :
    sshTransport(target,'worker',env.EXCHANGE_SSH_IDENTITY);
  const agent = createExecutor(channel,send,join(home,'receipts'),kinds,async (kind,job) => {
    if (kind !== 'meeting') return computeContentTask(kind,job,env);
    const req = job as { workspaceId: string; worker: string; payload: unknown };
    if (req?.worker !== target || !req.workspaceId) throw Error('wrong node');
    return executeMeetingComputation(req.workspaceId,req.payload,{ ...env, MN_STAGED_CLAUDE_TIMEOUT_MS:'600000' });
  },Date.now,local ? 3 : 5,bundledCommit);
  if (process.argv.includes('--check')) {
    process.stdout.write(JSON.stringify({target,kinds,ready:true,commit:bundledCommit})+'\n');
    return;
  }
  const state = join(home,'status.json');
  let last = 0, busy = false;
  const stop = schedulePump(agent,ok => {
    if (Date.now()-last < 10_000 && busy === agent.busy()) return;
    busy = agent.busy();
    last = Date.now();
    writeFileSync(state+'.tmp',JSON.stringify({target,kinds,ok,busy,at:last,commit:bundledCommit}));
    renameSync(state+'.tmp',state);
  },local);
  const shutdown = () => {
    stop();
    void agent.shutdown().then(() => process.exit(0),() => process.exit(1));
  };
  process.once('SIGTERM',shutdown);
  process.once('SIGINT',shutdown);
}
try { main(); } catch { process.stderr.write('Compute worker configuration unavailable\n'); process.exitCode = 1; }
