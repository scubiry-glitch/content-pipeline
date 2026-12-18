/**
 * 本机搬运工（launchd 每分钟跑一轮后退出）：在本机库领写作活 → 一次 ssh 与火山北京交换 → 结果写回本机库。
 * 统计写入 MOMENT_INBOX_STATE/stats.jsonl（含计数、耗时和程序版本，不含正文）。
 */
import { spawn } from 'node:child_process';
import { rename,writeFile,appendFile, mkdir, open, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import 'dotenv/config';
import pg, { type Pool } from 'pg';
import { DEFAULT_BELLA_GATEWAY } from '../modules/content-library/infographics/renderer.js';
import { runCourierCycle, type MailboxRequest, type MailboxResponse } from '../modules/content-library/moments/inbox.js';
import { writingDir } from '../config/momentWorker.js';
import { runtimeCommit } from '../kernel/operations/workerVersion.js';
import { readWritingHealth,type WritingHealth } from '../kernel/operations/writingRoute.js';
import { createMomentWriter } from '../modules/content-library/moments/claude.js';
import { writingTargetApproved } from '../modules/content-library/moments/writingPolicy.js';
import { routedClaim,runMiniBackup } from '../modules/content-library/moments/courierDispatch.js';
import { claimWritingJob,settleWritingJob } from '../modules/content-library/moments/writing.js';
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

function exchangeOverSsh(remote: string, command: string, timeoutMs: number) {
  return (req: MailboxRequest) => new Promise<MailboxResponse>((resolve, reject) => {
    const child = spawn('ssh', [
      '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=3',
      remote, command,
    ], { stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];

    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.stderr.resume();
    child.stdin.on('error', () => reject(Error('ssh-input')));
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(Error(signal ? `ssh-${signal}` : `ssh-exit-${code}`));
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(out).toString('utf8')) as MailboxResponse);
      } catch {
        reject(Error('mailbox-bad-json'));
      }
    });
    child.stdin.end(JSON.stringify(req));
  });
}

async function main() {
  const courierCommit = runtimeCommit();
  const env = process.env;
  const stateDir = writingDir();
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const lockPath = join(stateDir, 'courier.lock');
  let lock = await open(lockPath, 'wx').catch(() => null);
  if (!lock) {
    // 进程被杀会留下锁文件：超过 10 分钟视为遗留，清掉重来。
    const age = await stat(lockPath).then((st) => Date.now() - st.mtimeMs, () => 0);
    if (age > 600000) {
      await rm(lockPath, { force: true });
      lock = await open(lockPath, 'wx').catch(() => null);
    }
  }
  if (!lock) {
    console.log('[moment-courier] 上一轮仍在进行，跳过');
    return;
  }
  const pool = new pg.Pool({
    host: env.DB_HOST, port: Number(env.DB_PORT || 5432), database: env.DB_NAME, user: env.DB_USER, password: env.DB_PASSWORD,
    max: 2, connectionTimeoutMillis: 10000, application_name: 'moment-inbox-courier',
  });
  try {
    const tx = workspaceTransaction(pool);
    const target = { destination: env.MOMENT_INBOX_DESTINATION?.trim() || `${DEFAULT_BELLA_GATEWAY}/v1/messages`, model: 'glm-5.3-flash' };
    const leaseMinutes = Number(env.MOMENT_INBOX_LEASE_MINUTES ?? 60) || 60;
    const unified=env.MOMENT_INBOX_DISPATCH==='true';
    const writer=unified && env.MOMENT_INBOX_MINI_FALLBACK==='true' ? createMomentWriter(env) : null;
    const approved=writingTargetApproved(env,target);
    const mini=writingTargetApproved(env,writer);
    const previous=await readWritingHealth(stateDir);
    const workspaces=(await pool.query('SELECT id::text FROM workspaces ORDER BY id')).rows.map(r=>r.id as string);
    const exchange=exchangeOverSsh(
      env.MOMENT_INBOX_REMOTE?.trim() || 'root@14.103.101.18',
      env.MOMENT_INBOX_REMOTE_CMD?.trim() || 'node /root/worker/moment-inbox/moment-inbox.cjs mailbox',
      Number(env.MOMENT_INBOX_SSH_TIMEOUT_MS ?? 90000) || 90000,
    );
    const record=async (st:import('../modules/content-library/moments/inbox.js').CourierStat)=>{
      await appendFile(join(stateDir,'stats.jsonl'),JSON.stringify({ts:new Date().toISOString(),...st})+'\n',{mode:0o600});
    };
    let seen=0;
    let cooldownUntil=previous?.cooldownUntil??0;
    const s=await runCourierCycle({
      stateDir,cap:Number(env.MOMENT_INBOX_CAP ?? 15)||15,leaseMinutes,
      courierCommit,
      workspaces:async()=>workspaces,
      claim:async ws=> !unified ? claimWritingJob(tx,ws,target,env,{leaseMinutes}) : previous && approved
        ? routedClaim(tx,ws,'volcano-beijing',{...previous,mini,claimFailed:false},target,env,leaseMinutes) : 'disabled',
      settle:(job,raw,errored,rejected)=>settleWritingJob(tx,job.ws,job,raw,{errored,fastRetrySeconds:15,rejected}),
      exchange:async req=>{
        const resp=await exchange(req);
        if(resp.status?.destination===target.destination) seen=Date.parse(resp.status.seenAt)||0;
        // A healthy heartbeat alone cannot detect a failing model process.
        if (resp.results.length && resp.results.every(r=>!r.ok && r.error==='write-failed')) {
          cooldownUntil=Date.now()+180000;
        }
        return resp;
      },
      stat:record,
    });
    if (!unified) {
      console.log('[moment-courier]',JSON.stringify(s));
      return;
    }
    const health:WritingHealth={at:Date.now(),seen,ok:s.ok===true,approved,mini,cooldownUntil,claimFailed:!!s.claimError};
    const file=join(stateDir,'writing-health.json');
    await writeFile(file+'.tmp',JSON.stringify(health),{mode:0o600});
    await rename(file+'.tmp',file);
    if(writer && approved && mini) await runMiniBackup(tx,workspaces,health,writer,env,record);
    console.log('[moment-courier]', JSON.stringify(s));
  } finally {
    await pool.end().catch(() => {});
    await lock.close();
    await rm(lockPath, { force: true });
  }
}

main().catch((err) => {
  console.error('[moment-courier] 失败', (err as { code?: string })?.code ?? 'courier-failed');
  process.exitCode = 1;
});
