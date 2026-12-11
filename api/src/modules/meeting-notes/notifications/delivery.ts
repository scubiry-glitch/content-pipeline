import { createHash, randomUUID } from 'node:crypto';
import { evaluateEgressGate } from '../../../kernel/egress/index.js';
import type { DatabaseAdapter } from '../types.js';
import { PushError } from './settings.js';
import { buildMeetingPush, sendFeishuPush } from './transport.js';
import { planPushShare, publishPushShare } from './shareLink.js';

export type PushTx = <T>(ws: string, run: (db: DatabaseAdapter) => Promise<T>) => Promise<T>;

export async function collectAutomaticPushes(db: DatabaseAdapter, ws: string) {
  await db.query(`INSERT INTO mn_workspace_push_deliveries(workspace_id,meeting_id,run_id,dedupe_key,purpose,config_revision)
    SELECT s.workspace_id,a.id,r.id,'run:'||r.id::text,'automatic',s.revision
    FROM mn_workspace_push_settings s JOIN mn_runs r ON r.workspace_id=s.workspace_id
    JOIN assets a ON a.workspace_id=s.workspace_id AND a.id=r.scope_id::text
    WHERE s.workspace_id=$1 AND s.enabled AND s.webhook_url<>'' AND r.state='succeeded'
      AND r.scope_kind='meeting' AND r.axis='all' AND r.module<>'ceo'
      AND a.created_at>=s.activated_at
      AND r.finished_at>=s.activated_at AND a.is_deleted IS NOT TRUE AND a.metadata ? 'analysis'
      AND coalesce(r.metadata#>>'{callback,callbackUrl}','')<>s.webhook_url
    ON CONFLICT(workspace_id,dedupe_key) DO NOTHING`,[ws]);
  // A crashed sender may already have reached Feishu. Never automatically re-send these rows.
  await db.query(`UPDATE mn_workspace_push_deliveries SET state='uncertain',error_code='PROCESS_INTERRUPTED_UNKNOWN',finished_at=now()
    WHERE workspace_id=$1 AND state='sending' AND started_at<now()-interval '2 minutes'`,[ws]);
}

export async function enqueuePushTest(db: DatabaseAdapter, ws: string, requestId: string, meetingId?: string) {
  const row=(await db.query(`SELECT s.revision,a.id AS meeting_id,r.id AS run_id FROM mn_workspace_push_settings s
    JOIN mn_runs r ON r.workspace_id=s.workspace_id JOIN assets a ON a.workspace_id=s.workspace_id AND a.id=r.scope_id::text
    WHERE s.workspace_id=$1 AND s.webhook_url<>'' AND r.state='succeeded' AND r.scope_kind='meeting' AND r.axis='all'
      AND r.module<>'ceo' AND a.is_deleted IS NOT TRUE AND a.metadata ? 'analysis' AND ($2::text IS NULL OR a.id=$2)
    ORDER BY r.finished_at DESC LIMIT 1`,[ws,meetingId??null])).rows[0];
  if(!row) throw new PushError(409,'请先配置 webhook，并选择本工作区一篇已解析完成的会议');
  const result=await db.query(`INSERT INTO mn_workspace_push_deliveries(workspace_id,meeting_id,run_id,dedupe_key,purpose,config_revision)
    VALUES($1,$2,$3,$4,'test',$5) ON CONFLICT(workspace_id,dedupe_key) DO UPDATE SET dedupe_key=EXCLUDED.dedupe_key
    RETURNING id`,[ws,row.meeting_id,row.run_id,'test:'+requestId,row.revision]);
  return String(result.rows[0].id);
}

export async function preparePush(db: DatabaseAdapter, ws: string, id?: string) {
  const row=(await db.query(`SELECT j.id,j.meeting_id,j.run_id,j.purpose,j.config_revision,s.enabled,s.revision,s.webhook_url,
      s.public_base_url,s.confirmed_by,a.title,a.confidentiality,w.name AS workspace_name,
      a.metadata->'analysis' AS analysis,
      CASE WHEN a.metadata#>>'{analysis,_generated,runId}'=r.id::text THEN r.metadata->'qualityGate' END AS quality_gate,
      r.state AS run_state,a.metadata ? 'analysis' AS has_analysis
    FROM mn_workspace_push_deliveries j JOIN mn_workspace_push_settings s ON s.workspace_id=j.workspace_id
    JOIN workspaces w ON w.id=j.workspace_id JOIN assets a ON a.workspace_id=j.workspace_id AND a.id=j.meeting_id
    JOIN mn_runs r ON r.workspace_id=j.workspace_id AND r.id=j.run_id AND r.scope_id::text=a.id
    WHERE j.workspace_id=$1 AND j.state='pending' AND ($2::uuid IS NULL OR j.id=$2)
      AND a.is_deleted IS NOT TRUE ORDER BY j.created_at LIMIT 1 FOR UPDATE OF j,a SKIP LOCKED`,[ws,id??null])).rows[0];
  if(!row)return null;
  if(row.config_revision!==row.revision || (row.purpose==='automatic'&&!row.enabled) || row.run_state!=='succeeded' || !row.has_analysis){
    await db.query("UPDATE mn_workspace_push_deliveries SET state='cancelled',error_code='CONFIG_OR_SOURCE_CHANGED',finished_at=now() WHERE workspace_id=$1 AND id=$2",[ws,row.id]);
    return null;
  }
  const share=await planPushShare(db,ws,row.meeting_id,row.confirmed_by);
  const card=buildMeetingPush({meetingId:row.meeting_id,workspaceId:ws,workspaceName:row.workspace_name,title:row.title,
    publicBaseUrl:row.public_base_url,analysis:row.analysis,qualityGate:row.quality_gate,shareToken:share.token});
  const target='feishu:workspace:'+ws+':'+createHash('sha256').update(row.webhook_url).digest('hex').slice(0,16);
  const gate=await evaluateEgressGate(db,{workspaceId:ws,channel:'feishu',destination:target,
    items:[{id:row.meeting_id,confidentiality:row.confidentiality}],
    payloadSummary:createHash('sha256').update(JSON.stringify(card)).digest('hex'),actorId:row.confirmed_by});
  if(!gate.allowed){
    await db.query("UPDATE mn_workspace_push_deliveries SET state='blocked',error_code='EGRESS_CONFIRMATION_REQUIRED',egress_audit_id=$3,finished_at=now() WHERE workspace_id=$1 AND id=$2",[ws,row.id,gate.auditId]);
    return null;
  }
  await publishPushShare(db,share);
  const token=randomUUID();
  await db.query("UPDATE mn_workspace_push_deliveries SET state='sending',claim_token=$3,attempts=attempts+1,started_at=now(),egress_audit_id=$4 WHERE workspace_id=$1 AND id=$2",[ws,row.id,token,gate.auditId]);
  return {id:String(row.id),token,url:String(row.webhook_url),card};
}

/** Claim and egress audit are committed before any external side effect. */
export async function deliverPush(ws: string, tx: PushTx, id?: string, fetcher: typeof fetch=fetch) {
  const claim=await tx(ws,db=>preparePush(db,ws,id));
  if(!claim)return false;
  const result=await sendFeishuPush(claim.url,claim.card,fetcher);
  await tx(ws,db=>db.query(`UPDATE mn_workspace_push_deliveries SET state=$4,error_code=$5,finished_at=now()
    WHERE workspace_id=$1 AND id=$2 AND claim_token=$3 AND state='sending'`,[ws,claim.id,claim.token,result.state,result.code]));
  return true;
}
