import type { DatabaseAdapter } from '../../types.js';

export type RelationVersion = {
  workspace: string;
  meeting: string;
  prior: string;
  id: string;
  from: string;
  to: string;
  rel: string;
  created: string;
  sourceCreated: string;
  targetCreated: string;
  firstAt: string;
  sameRun: boolean;
  stored: boolean;
  matched: boolean;
  assigned: boolean;
};
type Db = Pick<DatabaseAdapter, 'query'>;
const stamp = (t: string) => `to_char(${t} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const visible = (alias: string) => `${alias}.workspace_id=$1 AND ${alias}.is_hidden IS NOT TRUE
 AND ${alias}.is_deleted IS NOT TRUE AND ${alias}.confidentiality IN ('public','internal')
 AND ${alias}.metadata->>'archived' IS DISTINCT FROM 'true'`;
const live = (alias: string) => `${alias}.workspace_id=$1 AND ${alias}.node_status='active'
 AND ${alias}.retracted_at IS NULL AND ${alias}.confidentiality IN ('public','internal')`;
// Hash in the database. Neither transcript, actor, statement nor source IDs
// are copied into run metadata. Progress, derived dates and updated_at may
// change independently of the evidence for this specific relationship.
const document = (
  a: string,
) => `jsonb_build_array(${a}.id,${a}.metadata->>'occurred_at',${a}.metadata->>'meeting_date',
 encode(sha256(convert_to(${a}.content,'UTF8')),'hex'))`;
const decision = (d: string) => `jsonb_build_array(${d}.id,${d}.source,${d}.title,${d}.proposer_person_id,
 ${d}.proposer_raw_name,${d}.anchor_turns,${d}.metadata->'quote',${d}.metadata->'origin',
 ${d}.metadata->'summaryConflict',${d}.is_current,${d}.superseded_by_id)`;

// The owning run must be the original run of this meeting, not a later
// backfill replay under another meeting's lock. A missing version is unknown.
// Keep the original direct:v1 payload intact. Re-raise counts, latest meeting
// and resolution status are derived and cannot move the original question.
const material = `WITH jobs AS (
 SELECT j.id,j.scope_id,j.finished_at,j.metadata,
 row_number() OVER(PARTITION BY j.scope_id ORDER BY j.finished_at,j.id) AS n
 FROM mn_runs j JOIN assets a ON a.id=j.scope_id::text AND ${visible('a')}
 WHERE j.workspace_id=$1 AND j.scope_kind='meeting' AND j.module='mn'
 AND j.scope_id::text=ANY($2::text[]) AND (
  ($3::uuid IS NULL AND j.state='succeeded' AND j.finished_at>=a.created_at)
  OR (j.id=$3 AND j.state='running'))
), versions AS (
 SELECT r.workspace_id::text AS workspace, a.id AS meeting,b.id AS prior,r.id::text AS id,
 r.src_type||':'||r.src_id::text AS "from",r.dst_type||':'||r.dst_id::text AS "to",r.rel,
 ${stamp('r.created_at')} AS created,
 ${stamp('coalesce(s.created_at,a.created_at)')} AS "sourceCreated",
 ${stamp('coalesce(c.created_at,d.created_at,q.created_at)')} AS "targetCreated",
 ${stamp('j.finished_at')} AS "firstAt",coalesce(j.id=r.run_id,false) AS "sameRun",
 coalesce(c.raw_name,d.proposer_raw_name,q.owner_raw_name,c.person_id::text,d.proposer_person_id::text,q.owner_person_id::text,'')<>'' AS assigned,
 j.metadata#>'{staged,stage2,versions}' AS saved,
 CASE WHEN j.id=r.run_id AND r.created_by='llm' AND a.content IS NOT NULL AND b.content IS NOT NULL
 AND (c.id IS NULL OR c.state IN ('on_track','at_risk','slipped','done'))
 AND r.evidence->0->>'quote' IS NOT NULL
 THEN encode(sha256(convert_to((jsonb_build_array(
  CASE WHEN q.id IS NULL THEN 'stage2:direct:v1' ELSE 'stage2:question:v1' END,r.workspace_id,r.run_id,r.id,
  r.src_type,r.src_id,r.dst_type,r.dst_id,r.rel,r.prompt_version,r.evidence,r.attrs,
  ${document('a')},${document('b')},${decision('s')},${decision('d')},
  c.id,c.source,c.text,c.person_id,c.raw_name,c.anchor_turns,c.evidence_refs)
  || CASE WHEN q.id IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(
   q.id,q.source,q.first_raised_meeting_id,q.text,q.owner_person_id,q.owner_raw_name,
   q.anchor_turns,q.metadata->'quote',q.metadata->'origin',q.metadata->'summaryConflict') END)::text,'UTF8')),'hex') END AS fingerprint
 FROM mn_relations r JOIN assets a ON a.id=r.meeting_id::text AND ${visible('a')}
 LEFT JOIN jobs j ON j.scope_id=r.meeting_id AND j.n=1
 LEFT JOIN mn_decisions s ON r.src_type='mn.decision' AND s.id=r.src_id AND s.meeting_id=r.meeting_id AND ${live('s')}
 LEFT JOIN mn_decisions d ON r.dst_type='mn.decision' AND d.id=r.dst_id AND ${live('d')}
 LEFT JOIN mn_commitments c ON r.dst_type='mn.commitment' AND c.id=r.dst_id AND ${live('c')}
 LEFT JOIN mn_open_questions q ON r.dst_type='mn.question' AND q.id=r.dst_id AND ${live('q')}
 AND q.source='staged' AND q.metadata->>'origin' IS DISTINCT FROM 'summary'
 AND NOT (q.metadata ? 'summaryConflict') AND nullif(trim(q.metadata->>'quote'),'') IS NOT NULL
 JOIN assets b ON b.id=coalesce(c.meeting_id,d.meeting_id,q.first_raised_meeting_id)::text AND b.id<>a.id AND ${visible('b')}
 WHERE r.workspace_id=$1 AND r.status='active' AND r.layer='L2' AND a.id=ANY($2::text[])
 AND ($3::uuid IS NULL AND b.id=ANY($2::text[]) OR r.run_id=$3 AND j.id=$3)
 AND ((r.rel IN ('progresses','completes','cancels') AND r.src_type='mn.meeting' AND r.src_id=r.meeting_id AND c.id IS NOT NULL)
 OR (r.rel IN ('based_on','reaffirms','supersedes') AND s.id IS NOT NULL AND d.id IS NOT NULL)
 OR (q.id IS NOT NULL AND (
  (r.rel='re_raises' AND r.src_type='mn.meeting' AND r.src_id=r.meeting_id)
  OR (r.rel='resolves' AND s.id IS NOT NULL AND s.source='staged'
   AND s.metadata->>'origin' IS DISTINCT FROM 'summary' AND NOT (coalesce(s.metadata,'{}'::jsonb) ? 'summaryConflict')))))
)`;

export async function captureRelationVersions(db: Db, workspace: string, meeting: string, runId: string) {
  if (!workspace || !meeting || !runId) return;
  const { rows } = await db.query(
    material + ' SELECT DISTINCT fingerprint FROM versions WHERE fingerprint IS NOT NULL',
    [workspace, [meeting], runId],
  );
  return [
    ...new Set<string>(
      rows.flatMap((row) =>
        typeof row.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(row.fingerprint)
          ? [row.fingerprint]
          : [],
      ),
    ),
  ].sort();
}
export async function readRelationVersions(
  db: Db,
  workspace: string,
  ids: string[],
): Promise<RelationVersion[]> {
  if (!workspace || !ids.length) return [];
  const { rows } = await db.query(
    material +
      ` SELECT workspace,meeting,prior,id,"from","to",rel,created,
 "sourceCreated","targetCreated","firstAt","sameRun",assigned,
 coalesce(jsonb_typeof(saved)='array',false) AS stored,
 coalesce(jsonb_typeof(saved)='array' AND saved ? fingerprint,false) AS matched
 FROM versions`,
    [workspace, ids, null],
  );
  return rows;
}
