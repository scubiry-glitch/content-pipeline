import {
  evaluateEgressGate,
  egressPayloadHash,
  highestConfidentialityOf,
  type EgressCheckRequest,
  type EgressDbLike,
} from './gate.js';

export type EgressApproval = { auditId: string; reason: string };
/** Caller commits this read-committed transaction before dispatch. Audit rows are append-only. */
export async function evaluateSingleUseEgress(
  db: EgressDbLike,
  req: Omit<EgressCheckRequest, 'confirmedBy' | 'humanConfirmed' | 'confirmationReason'>,
  approval: EgressApproval | undefined,
  sessionActor: boolean,
) {
  const secret = highestConfidentialityOf(req.items).level === 'secret';
  if (approval && !secret)
    return evaluateEgressGate(db, req, { blockReason: '已选证据与原商密确认请求不一致，须重新发起出图' });
  if (approval && sessionActor && req.actorId) {
    const hash = egressPayloadHash(req);
    const original = await db.query(
      `SELECT id FROM kernel_egress_audit WHERE workspace_id=$1 AND id=$2 AND channel=$3
     AND actor_id=$4 AND decision='blocked' AND payload_hash=$5 AND destination IS NOT DISTINCT FROM $6`,
      [req.workspaceId, approval.auditId, req.channel, req.actorId, hash, req.destination ?? null],
    );
    if (original.rows.length) {
      const priorId = String(original.rows[0].id);
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('egress-audit:'||$1,0))", [priorId]);
      const previous = await db.query(
        `SELECT 1 FROM kernel_egress_audit WHERE workspace_id=$1 AND channel=$2 AND actor_id=$3 AND payload_hash=$4
       AND decision='confirmed_allowed' AND starts_with(reason,$5) LIMIT 1`,
        [req.workspaceId, req.channel, req.actorId, hash, '[' + priorId + '] '],
      );
      if (!previous.rows.length)
        return evaluateEgressGate(
          db,
          { ...req, humanConfirmed: true, confirmedBy: req.actorId, confirmationReason: approval.reason },
          { confirmationFor: priorId },
        );
    }
  }
  return evaluateEgressGate(db, req);
}
