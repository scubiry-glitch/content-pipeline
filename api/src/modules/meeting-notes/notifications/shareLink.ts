import { randomUUID } from 'node:crypto';
import type { DatabaseAdapter } from '../types.js';

export interface PushSharePlan {
  workspaceId: string; meetingId: string; actor: string; id: string; token: string;
  create: boolean; expiresAt: string | null;
}
/** The caller locks the source asset and delivery together for this transaction. */
export async function planPushShare(db: DatabaseAdapter, ws: string, meetingId: string, actor: string): Promise<PushSharePlan> {
  const share = (await db.query(`SELECT s.id,s.share_token,s.expires_at FROM mn_meeting_shares s
    JOIN assets a ON a.id=s.meeting_id AND a.workspace_id=$1
    WHERE s.meeting_id=$2 AND s.mode='link' AND a.is_deleted IS NOT TRUE
      AND (s.expires_at IS NULL OR s.expires_at>now())
    ORDER BY s.created_at DESC LIMIT 1 FOR SHARE OF s`, [ws,meetingId])).rows[0];
  if (share) return { workspaceId: ws, meetingId, actor, id: share.id, token: share.share_token,
    create: false, expiresAt: share.expires_at ?? null };
  // Planning is memory-only: a blocked egress must never create a public capability.
  return { workspaceId: ws, meetingId, actor, id: randomUUID(), token: randomUUID(), create: true,
    expiresAt: new Date(Date.now()+7*24*60*60*1000).toISOString() };
}
/** Publish only after the final card has passed the egress gate, in the claim transaction. */
export async function publishPushShare(db: DatabaseAdapter, plan: PushSharePlan): Promise<void> {
  if (!plan.create) return;
  const result = await db.query(`INSERT INTO mn_meeting_shares(id,meeting_id,share_token,mode,targets,created_by,expires_at)
    SELECT $3::uuid,a.id,$4::uuid,'link','[]'::jsonb,$5,$6::timestamptz FROM assets a
    WHERE a.workspace_id=$1 AND a.id=$2 AND a.is_deleted IS NOT TRUE RETURNING id`,
  [plan.workspaceId,plan.meetingId,plan.id,plan.token,plan.actor,plan.expiresAt]);
  if (result.rows.length!==1) throw new Error('PUSH_SHARE_SOURCE_UNAVAILABLE');
}
