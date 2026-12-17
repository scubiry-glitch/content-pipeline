import { z } from 'zod';
import { ReviewError, uuid } from './decision.js';
import { decisionFact, meetingItems, orgsSql } from './followFacts.js';
import type { SuggestDb } from './suggestRepository.js';

const base = z.object({
  itemId: uuid,
  itemKind: z.enum(['commitment', 'decision']),
  version: z.number().int().min(0).max(2147483646),
});
export const clarification = z
  .discriminatedUnion('action', [
    base
      .extend({
        action: z.literal('save'),
        boundary: z.string().trim().min(1).max(200),
        note: z.string().trim().min(1).max(1200),
        validFrom: z.string().datetime({ offset: true }).optional(),
        validUntil: z.string().datetime({ offset: true }).optional(),
        handoverAt: z.string().datetime({ offset: true }).optional(),
        commissionerId: uuid.optional(),
        executorId: uuid.optional(),
      })
      .strict(),
    base.extend({ action: z.literal('withdraw'), version: z.number().int().positive().max(2147483646) }).strict(),
  ])
  .refine(
    (b) =>
      b.action === 'withdraw' ||
      !b.validFrom ||
      !b.validUntil ||
      Date.parse(b.validFrom) < Date.parse(b.validUntil),
    'Invalid validity interval',
  );
export async function clarify(
  db: SuggestDb,
  ws: string,
  actor: string,
  id: string,
  key: string,
  body: z.infer<typeof clarification>,
) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['scope-automation:' + ws]);
  if (
    !(await db.query('SELECT FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 FOR SHARE', [ws, actor]))
      .rows.length
  )
    throw new ReviewError(403, 'FORBIDDEN');
  const fact = await decisionFact(db, ws, id, true);
  if (!fact.effective) throw new ReviewError(409, 'DECISION_SUPERSEDED');
  const table = body.itemKind === 'commitment' ? 'mn_commitments' : 'mn_decisions';
  await db.query(`SELECT FROM ${table} WHERE workspace_id=$1 AND id=$2 AND meeting_id=$3 FOR SHARE`, [
    ws,
    body.itemId,
    fact.meeting_id,
  ]);
  const item = (await meetingItems(db, ws, fact.meeting_id)).find(
    (x) => x.kind === body.itemKind && x.id === body.itemId,
  );
  if (!item) throw new ReviewError(404, 'NOT_FOUND');
  const replay = (
    await db.query(
      `SELECT id,version,decision_id=$4 AND request=$5::jsonb AS same FROM mn_scope_clarifications
 WHERE workspace_id=$1 AND actor=$2 AND request_key=$3`,
      [ws, actor, key, id, JSON.stringify(body)],
    )
  ).rows[0];
  if (replay) {
    if (!replay.same) throw new ReviewError(409, 'IDEMPOTENCY_CONFLICT');
    return { id: replay.id, version: replay.version };
  }
  const prev = (
    await db.query(
      `SELECT version,request->>'action' AS action FROM mn_scope_clarifications
 WHERE workspace_id=$1 AND decision_id=$2 AND item_kind=$3 AND item_id=$4 ORDER BY version DESC LIMIT 1`,
      [ws, id, body.itemKind, body.itemId],
    )
  ).rows[0];
  if ((prev?.version ?? 0) !== body.version || (body.action === 'withdraw' && prev?.action !== 'save'))
    throw new ReviewError(409, 'CLARIFICATION_STALE');
  if (body.action === 'save') {
    const ids = [...new Set([body.commissionerId, body.executorId].filter(Boolean))];
    if (
      ids.length &&
      (await db.query(orgsSql + ' AND e.id=ANY($2::uuid[]) FOR SHARE OF e', [ws, ids])).rows.length !== ids.length
    )
      throw new ReviewError(422, 'INVALID_PARTY');
  }
  const source = { meetingId: fact.meeting_id, anchors: item.anchors ?? [], scopeId: fact.scope_id };
  return (
    await db.query(
      `INSERT INTO mn_scope_clarifications(workspace_id,decision_id,item_kind,item_id,actor,request_key,version,request,source)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,version`,
      [
        ws,
        id,
        body.itemKind,
        body.itemId,
        actor,
        key,
        body.version + 1,
        JSON.stringify(body),
        JSON.stringify(source),
      ],
    )
  ).rows[0];
}
