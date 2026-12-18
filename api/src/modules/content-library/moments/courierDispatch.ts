import { beijing,localMac } from '../../../kernel/operations/dispatchPolicy.js';
import { writingRoute, type WritingHealth } from '../../../kernel/operations/writingRoute.js';
import type { MomentTransaction } from './worker.js';
import { claimWritingJob,settleWritingJob } from './writing.js';
import { writingTargetApproved,type WriterTarget } from './writingPolicy.js';
import type { MomentWriter } from './claude.js';
import type { CourierStat } from './inbox.js';

// Serialize intake with native writing runs. The card lease protects the async
// execution after this transaction commits. No lock is held during inference.
export function routedClaim(tx:MomentTransaction,ws:string,node:typeof beijing|typeof localMac,
  health:WritingHealth,target:WriterTarget,env:NodeJS.ProcessEnv,leaseMinutes:number) {
  return tx(ws,async db=>{
    if (!writingTargetApproved(env,target)) return 'disabled' as const;
    const {rows}=await db.query(`SELECT worker,free,features FROM dispatch_workers
      WHERE workspace_id=$1 AND NOT paused AND heartbeat>now()-interval '90 seconds'
      AND worker IN ('volcano-beijing','local-mac','laptop-worker')`,[ws]);
    if (!rows.length || rows.some(n=>n.features.includes('writing')) || !rows.some(n=>n.worker===node && n.free>0)) return 'idle' as const;
    await db.query(`INSERT INTO dispatch_tasks(workspace_id,task) VALUES($1,'writing')
      ON CONFLICT(workspace_id,task) DO NOTHING`,[ws]);
    const lock=await db.query(`SELECT failed_workers FROM dispatch_tasks
      WHERE workspace_id=$1 AND task='writing' AND (owner IS NULL OR expires<=now())
      AND (next_retry_at IS NULL OR next_retry_at<=now()) FOR UPDATE SKIP LOCKED`,[ws]);
    if (!lock.rows.length || writingRoute(rows,health,Date.now(),lock.rows[0].failed_workers)!==node) return 'idle' as const;
    const job=await claimWritingJob((_,fn)=>fn(db),ws,target,env,{leaseMinutes});
    if(typeof job!=='string') {
      await db.query(`UPDATE dispatch_tasks SET worker=$2,started=clock_timestamp(),outcome='dispatched',
        owner=NULL,expires=NULL,completed=NULL,attempts=$3,last_error=NULL,next_retry_at=NULL
        WHERE workspace_id=$1 AND task='writing'`,[ws,node,job.attempt]);
    }
    return job;
  });
}

export async function runMiniBackup(tx:MomentTransaction,workspaces:string[],h:WritingHealth,
  writer:MomentWriter,env:NodeJS.ProcessEnv,stat:(s:CourierStat)=>Promise<void>) {
  if (!h.mini || !writingTargetApproved(env,writer)) return;
  // At most one new card per tick. Never replay a job already sent over SSH.
  for (const ws of workspaces) {
    const job=await routedClaim(tx,ws,localMac,h,writer,env,15);
    if (typeof job==='string') {
      if(job==='local') await stat({type:'job',ws,executor:localMac,outcome:'local',reason:'policy'});
      continue;
    }
    let raw:string|null=null;
    let errored=false;
    try { raw=await writer.write(job.instructions,job.quote); } catch { errored=true; }
    let reason:string|null=null;
    const outcome=await settleWritingJob(tx,ws,job,raw,{errored,fastRetrySeconds:15,rejected:r=>{reason=r;}});
    await stat({type:'job',ws,executor:localMac,outcome,attempt:job.attempt,reason});
    return;
  }
}
