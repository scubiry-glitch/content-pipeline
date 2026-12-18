import { z } from 'zod';
import { ReviewError, uuid } from '../scope/decision.js';
import { visibleMeeting } from '../scope/visibility.js';
import type { SuggestDb } from '../scope/suggestRepository.js';
import { reportedItems } from './continuity.js';

export const handoverInput = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('transfer'),
      meetingId: uuid,
      from: uuid,
      to: uuid,
      effective: z.string().datetime({ offset: true }),
    })
    .strict(),
  z.object({ action: z.literal('withdraw'), eventId: uuid }).strict(),
]);

// A change of responsibility is a separate reviewed event, never a side effect
// of editing a scope, appearing as the reporter or participating in a meeting.
export async function saveHandover(
  db: SuggestDb,
  ws: string,
  actor: string,
  id: string,
  key: string,
  input: z.infer<typeof handoverInput>,
) {
  const member = await db.query(
    'SELECT FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 FOR SHARE',
    [ws, actor],
  );
  if (!member.rows.length) throw new ReviewError(403, 'FORBIDDEN');
  const c = (
    await db.query(
      `SELECT c.person_id,c.state,c.meeting_id FROM mn_commitments c
 WHERE c.workspace_id=$1 AND c.id=$2 AND c.node_status='active' AND c.retracted_at IS NULL
 AND c.confidentiality IN ('public','internal') AND ${visibleMeeting('c.meeting_id')} FOR UPDATE`,
      [ws, id],
    )
  ).rows[0];
  if (!c) throw new ReviewError(404, 'NOT_FOUND');
  const prior = (
    await db.query(
      `SELECT id,attrs->'request'=$4::jsonb AND attrs->>'actor'=$5 AS same
 FROM mn_relations WHERE workspace_id=$1 AND dst_id=$2 AND src_id=$3 AND src_type='human.handover'`,
      [ws, id, key, JSON.stringify(input), actor],
    )
  ).rows[0];
  if (prior) {
    if (!prior.same) throw new ReviewError(409, 'REQUEST_CONFLICT');
    return { id: String(prior.id) };
  }
  if (input.action === 'withdraw') {
    const existing = await db.query(
      `SELECT id FROM mn_relations r WHERE r.workspace_id=$1 AND r.dst_id=$2 AND r.id=$3
   AND r.src_type='human.handover' AND r.status='retracted' AND ${visibleMeeting('r.meeting_id')}`,
      [ws, id, input.eventId],
    );
    if (existing.rows.length) return { id: input.eventId };
    const row = await db.query(
      `UPDATE mn_relations r SET status='retracted',updated_at=now()
   WHERE workspace_id=$1 AND dst_id=$2 AND id=$3 AND src_type='human.handover' AND status='active' AND dst_type='mn.commitment'
   AND rel='handover' AND created_by='human' AND ${visibleMeeting('r.meeting_id')} RETURNING id`,
      [ws, id, input.eventId],
    );
    if (!row.rows.length) throw new ReviewError(404, 'NOT_FOUND');
    await applyHandovers(db, ws, [id]);
    return { id: input.eventId };
  }
  if (input.from === input.to || input.from !== c.person_id || ['done', 'cancelled'].includes(c.state))
    throw new ReviewError(409, 'OWNER_CHANGED');
  const proof = (await reportedItems(db, ws, input.meetingId, null)).find(
    (e) =>
      e.kind === 'commitment' && e.id === id && e.status === 'active' && e.turn && e.rel === 'progresses',
  );
  if (!proof) throw new ReviewError(409, 'NO_REPORT');
  const allowed = await db.query(
    `SELECT FROM mn_people p JOIN mn_meeting_participants a ON a.confirmed_person_id=p.id
 JOIN v_mn_meeting m ON m.id=$4 AND m.workspace_id=$1
 WHERE p.workspace_id=$1 AND p.id=$2 AND p.metadata->>'is_person' IS DISTINCT FROM 'false'
 AND coalesce(p.metadata->>'person_kind','person')='person' AND a.meeting_id=$3 AND a.status='confirmed' AND m.meeting_date<=$5
 AND NOT EXISTS(SELECT FROM mn_relations r WHERE r.workspace_id=$1 AND dst_id=$6 AND src_type='human.handover'
 AND status='active' AND (meeting_date>=$5 OR meeting_date>now()))`,
    [ws, input.to, input.meetingId, c.meeting_id, input.effective, id],
  );
  if (!allowed.rows.length) throw new ReviewError(409, 'INVALID_HANDOVER');
  const created = await db.query(
    `INSERT INTO mn_relations(workspace_id,src_type,src_id,dst_type,dst_id,rel,layer,
 meeting_id,meeting_date,evidence,attrs,created_by,status) VALUES($1,'human.handover',$2,'mn.commitment',$3,'handover','L2',
 $4,$5,$6,$7,'human','active') RETURNING id`,
    [
      ws,
      key,
      id,
      input.meetingId,
      input.effective,
      JSON.stringify([{ turn: proof.turn }]),
      JSON.stringify({ request: input, actor }),
    ],
  );
  await applyHandovers(db, ws, [id]);
  return { id: String(created.rows[0].id) };
}

// Replay the chain from the original owner. If an earlier link is withdrawn,
// a subsequent change is valid only if its named predecessor still owns it.
export async function applyHandovers(db: SuggestDb, ws: string, ids: string[]) {
  if (!ids.length) return;
  await db.query(
    `WITH RECURSIVE e AS (
 SELECT r.dst_id,r.status,r.meeting_date,r.attrs#>>'{request,from}' AS prev,r.attrs#>>'{request,to}' AS next,
 row_number() over(partition by r.dst_id order by r.created_at,r.id) AS created,
 row_number() over(partition by r.dst_id order by r.meeting_date,r.created_at,r.id) AS seq
 FROM mn_relations r WHERE workspace_id=$1 AND dst_id=ANY($2::uuid[]) AND dst_type='mn.commitment'
 AND src_type='human.handover' AND rel='handover' AND created_by='human'
 ), steps(id,n,owner) AS (
 SELECT dst_id,0::bigint,prev FROM e WHERE created=1
 UNION ALL
 SELECT s.id,e.seq,CASE WHEN e.status='active' AND e.meeting_date<=now() AND s.owner=e.prev
 THEN e.next ELSE s.owner END FROM steps s JOIN e ON e.dst_id=s.id AND e.seq=s.n+1
 ), final AS (SELECT DISTINCT ON(id) id,owner FROM steps ORDER BY id,n DESC)
 UPDATE mn_commitments c SET person_id=p.id,updated_at=now() FROM final f
 JOIN mn_people p ON p.id::text=f.owner AND p.workspace_id=$1
 WHERE c.workspace_id=$1 AND c.id=f.id AND c.node_status='active' AND c.person_id IS DISTINCT FROM p.id
 AND EXISTS(SELECT FROM e WHERE e.dst_id=c.id AND c.person_id::text IN(e.prev,e.next))`,
    [ws, ids],
  );
}

// Re-evaluate future handovers from the daily worker, never during a read.
export async function refreshHandovers(db: SuggestDb) {
  const groups = await db.query(`SELECT r.workspace_id,array_agg(DISTINCT r.dst_id) AS ids
 FROM mn_relations r JOIN mn_commitments c ON c.workspace_id=r.workspace_id AND c.id=r.dst_id
 WHERE r.src_type='human.handover' AND r.rel='handover' AND r.status='active'
 AND r.meeting_date<=now() AND c.node_status='active' AND c.state NOT IN ('done','cancelled')
 GROUP BY r.workspace_id`);
  for (const row of groups.rows) await applyHandovers(db, row.workspace_id, row.ids);
}
export async function handoverTimeline(
  db: SuggestDb,
  ws: string,
  id: string,
  scope: string | null,
  opts: { asOf?: string; knownAt?: string },
) {
  const r = await db.query(
    `SELECT r.id,r.meeting_id AS "meetingId",r.meeting_date AS "effectiveAt",r.created_at AS "knownAt",
 old.id AS prev_id,p.id AS next_id,r.evidence->0->>'turn' AS turn,p.canonical_name AS owner,old.canonical_name AS previous,
 CASE WHEN r.status='retracted' AND ($5::timestamptz IS NULL OR r.updated_at<=$5) THEN 'retracted'
 WHEN r.meeting_date>now() THEN 'scheduled' ELSE 'active' END AS status
 FROM mn_relations r JOIN mn_people p ON p.workspace_id=$1 AND p.id::text=r.attrs#>>'{request,to}'
 JOIN mn_people old ON old.workspace_id=$1 AND old.id::text=r.attrs#>>'{request,from}'
 WHERE r.workspace_id=$1 AND dst_id=$2 AND src_type='human.handover' AND dst_type='mn.commitment'
 AND rel='handover' AND created_by='human' AND r.status IN ('active','retracted') AND ${visibleMeeting('r.meeting_id')}
 AND ($3::uuid IS NULL OR EXISTS(SELECT FROM mn_scope_members b WHERE b.workspace_id=$1 AND b.scope_id=$3 AND b.meeting_id=r.meeting_id))
 AND ($4::timestamptz IS NULL OR r.meeting_date<=$4) AND ($5::timestamptz IS NULL OR r.created_at<=$5)
 ORDER BY r.meeting_date,r.created_at,r.id`,
    [ws, id, scope, opts.asOf ?? null, opts.knownAt ?? null],
  );
  let owner = r.rows[0]?.prev_id;
  return r.rows
    .map(({ prev_id, next_id, ...row }) => {
      const status = row.status !== 'retracted' && owner !== prev_id ? 'blocked' : row.status;
      if (status === 'active') owner = next_id;
      return { ...row, status, turn: Number(row.turn), rel: 'handover' };
    })
    .reverse();
}
