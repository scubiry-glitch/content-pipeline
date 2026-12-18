import { join } from 'node:path';
import type { Pool } from 'pg';
import { createPipelineDBAdapter, createPipelineDeps, createPipelineLLMAdapter,
  llmUsageStorage, type LLMUsageCounter } from '../modules/meeting-notes/adapters/pipeline.js';
import { runStagedMode } from '../modules/meeting-notes/runs/staged/stagedRunner.js';
import { takeBellaUsage } from '../lib/archiveBatch.js';

// Historical tickets live outside mn_runs. Verify their lease and the exact source before each dispatch.
import { enforceEgressGate } from '../kernel/egress/index.js';
import { withMeetingWorkspace } from '../kernel/operations/accountSlots.js';
import { withMeetingExchangeRun } from '../providers/meetingExchange.js';
import { withRunArchive } from '../lib/archiveBatch.js';
import { visibleAsset } from '../modules/meeting-notes/scope/visibility.js';

export type Ticket = {
  kind:'review'|'staged'; owner:string; workspaceId:string; runId:string; meetingId:string;
  batchId:string; sourceHash:string; analysisHash:string; inputHash:string; pass?:string;
};
export type QualityPolicy = {target:string;workspaceId:string;instance:string;online:()=>boolean};
type DB = {query:(sql:string,args:any[])=>Promise<{rows:any[]}>};
export async function verifyQualityTicket(db:DB,t:Ticket,policy:QualityPolicy,accountId:string|null) {
  const staged = t.kind === 'staged';
  if (policy.target !== 'laptop-worker' || !policy.online() || t.batchId !== '20261208-laptop' ||
      !policy.workspaceId || t.workspaceId !== policy.workspaceId ||
      !(staged || (t.kind === 'review' && ['before','after'].includes(t.pass ?? '')))) {
    throw Error('quality scope denied');
  }
  const filter = staged ?
    "q.run_id=$8::uuid AND q.review_input_hash=$7 AND EXISTS (SELECT 1 FROM mn_archive_quality.reviews r " +
    "WHERE r.workspace_id=q.workspace_id AND r.meeting_id=q.meeting_id AND r.batch_id=q.batch_id " +
    "AND r.input_hash=$7 AND r.source_hash=$5 AND r.analysis_hash=$6 AND r.state='done' " +
    "AND r.pass='before' AND r.input->>'scope'='in_scope')" :
    "q.pass=$8 AND q.input_hash=$7 AND q.input->>'scope'='in_scope'";
  const result = await db.query(
    `SELECT 1 FROM mn_archive_quality.${staged?'staged_repairs':'reviews'} q
     JOIN assets a ON a.workspace_id=q.workspace_id AND a.id=q.meeting_id::text
     WHERE q.workspace_id=$1 AND q.batch_id=$2 AND q.meeting_id=$3
       AND q.state='running' AND q.lease_owner=$4 AND q.lease_until>clock_timestamp()
       AND q.source_hash=$5 AND q.analysis_hash=$6 AND ${filter}
       AND ${visibleAsset('a')}
       AND encode(sha256(convert_to(a.content,'UTF8')),'hex')=$5
       AND encode(sha256(convert_to(coalesce((a.metadata->'analysis')::text,''),'UTF8')),'hex')=$6
       AND EXISTS (SELECT 1 FROM dispatch_workers d WHERE d.workspace_id=$1 AND d.worker='laptop-worker'
         AND d.instance=$9 AND NOT d.paused AND 'meeting'=ANY(d.features) AND d.heartbeat>clock_timestamp()-interval '90 seconds')
       AND EXISTS (SELECT 1 FROM kernel_bella_accounts b WHERE b.workspace_id=$1 AND b.enabled
         AND ($10::text IS NULL OR b.account_id=$10))`,
    [t.workspaceId,t.batchId,t.meetingId,t.owner,t.sourceHash,t.analysisHash,t.inputHash,
      staged ? t.runId : t.pass,policy.instance,accountId]);
  if (!result.rows.length || !policy.online()) throw Error('quality lease expired');
}

export function withQualityTicket<T>(policy:QualityPolicy,t:Ticket,run:()=>Promise<T>) {
  const {workspaceId,runId,meetingId,batchId} = t;
  return withRunArchive({runId,archiveBatchId:batchId},() => withMeetingWorkspace(workspaceId,() =>
    withMeetingExchangeRun({
      workspaceId,runId,node:'laptop-worker',sources:()=>[],
      async verify(lease,payload,approvedBy,phase,_sources,batch) {
        if (batch !== batchId) throw Error('quality batch mismatch');
        await lease.scoped(async db => {
          await verifyQualityTicket(db,t,policy,lease.account?.id ?? null);
          if (phase === 'receipt') return;
          await enforceEgressGate(db,{
            workspaceId,channel:'webhook',destination:'laptop-worker/bella-openapi.ke.com/'+payload.model,
            items:[{id:meetingId,confidentiality:'internal'}],humanConfirmed:true,confirmedBy:approvedBy,
            actorId:approvedBy,payloadSummary:JSON.stringify([batchId,runId,payload]),
          },async gate => { if (!gate.auditId) throw Error('quality audit denied'); });
        });
      },
    },run)));
}

type Runner = { tick():Promise<void>; stop():Promise<void> };
type Init = {pool:Pool;stopFile?:string;instance:string;online:()=>boolean;queue:{
  reserveBackground(): null | (()=>void);
  stats():{running:number;pending:number;concurrency:number};
}};
type Staged = {runId:string;meetingId:string;query:DB['query'];counter:LLMUsageCounter};
export async function loadQualityRunner(target:string,enabled:boolean) {
  if (target !== 'laptop-worker' || !enabled) return;
  const path = join(process.cwd(),'..','scripts','quality-review-runner','mini.ts');
  const { BATCH_ID, WORKSPACE_ID, createMiniQualityRunner } = await import(path);
  if (BATCH_ID !== '20261208-laptop' || !WORKSPACE_ID || typeof createMiniQualityRunner !== 'function') {
    throw Error('quality runner unavailable');
  }
  return (opts:Init):Runner => {
    const policy = {target,workspaceId:WORKSPACE_ID,online:opts.online,instance:opts.instance};
    const llm = createPipelineLLMAdapter();
    return createMiniQualityRunner({
      ...opts, takeBellaUsage,
      withTicket: <T>(ticket:Ticket,call:()=>Promise<T>) => withQualityTicket(policy,ticket,call),
      generate: (system:string,prompt:string) => llm.completeWithSystem(system,prompt,{
        provider:'claude-cli',model:'glm-5.3-flash',responseFormat:'json',
      }),
      runStaged: ({query,runId,meetingId,counter}:Staged) => {
        const deps = createPipelineDeps({
          db:createPipelineDBAdapter((sql,args = []) => query(sql,args)),
          experts:{invoke:async () => {throw Error('experts disabled');}},
          expertApplication:{resolveForMeetingKind:()=>null,shouldSkipExpertAnalysis:()=>true},
          eventBus:{publish:async () => {},subscribe:()=>{},unsubscribe:()=>{}},
        });
        return llmUsageStorage.run(counter,() => runStagedMode(deps,{
          runId,meetingId,writeStep:async()=>{},wikiRoot:null,onlyCurrentMeeting:true,
        }));
      },
    });
  };
}
