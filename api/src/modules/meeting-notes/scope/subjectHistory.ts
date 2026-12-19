import { sourceProjection } from '../../../kernel/registry/identity.js';
import type { SuggestDb } from './suggestRepository.js';
import { effectiveDecisions, latestNotes, ledgerSql, orgsSql } from './followFacts.js';
import { visibleAsset } from './visibility.js';
import { ReviewError } from './decision.js';

const subjects = {
  person: `SELECT id,canonical_name AS name,aliases FROM mn_people WHERE workspace_id=$1
 AND metadata->>'is_person' IS DISTINCT FROM 'false' AND coalesce(metadata->>'person_kind','person')='person'`,
  organization: orgsSql,
  project: `SELECT s.id,s.name,ARRAY(SELECT x.alias FROM kernel_registry_entries r JOIN kernel_registry_aliases x
 ON x.workspace_id=$1 AND x.entry_id=r.id WHERE r.workspace_id=$1 AND r.kind='scope'
 AND r.external_key='mn_scope:'||s.id::text ORDER BY x.alias) AS aliases
 FROM mn_scopes s WHERE s.workspace_id=$1 AND s.kind='project' AND s.status='active'`,
};
// This is a cutoff on currently verifiable evidence. Revoked links never reappear at an earlier cutoff.
export async function history(db: SuggestDb, ws: string, id: string, kind: keyof typeof subjects, asOf: string) {
  const subject = (await db.query(`SELECT * FROM (${subjects[kind]}) subject WHERE id=$2`, [ws, id])).rows[0];
  if (!subject) throw new ReviewError(404, 'NOT_FOUND');
  const result = await db.query(
    `WITH parties AS (${orgsSql}), notes AS (
 SELECT d.meeting_id,n.id,n.version,n.item_id,n.item_kind,d.scope_id,n.source,n.created_at,n.request,c.name commissioner,e.name executor
 FROM (${latestNotes}) n JOIN (${effectiveDecisions}) d ON n.decision_id=d.id AND d.effective
 JOIN (${ledgerSql}) l ON l.id=n.item_id AND l.kind=n.item_kind AND l.meeting_id=d.meeting_id
 LEFT JOIN parties c ON c.id::text=n.request->>'commissionerId'
 LEFT JOIN parties e ON e.id::text=n.request->>'executorId'
 WHERE n.request->>'action'='save' AND n.created_at<=$3
 AND coalesce((n.request->>'validFrom')::timestamptz,'-infinity')<=$3
 AND coalesce((n.request->>'validUntil')::timestamptz,'infinity')>$3)
 SELECT v.id AS "meetingId",v.title,
 ARRAY(SELECT jsonb_build_object('id',l.id,'kind',l.kind,'text',l.text)
 FROM (${ledgerSql}) l WHERE l.meeting_id::text=v.id AND (
   ($4='person' AND l.kind='commitment' AND EXISTS(
    SELECT FROM mn_commitments c WHERE c.workspace_id=$1 AND c.id=l.id AND c.person_id=$2 AND c.updated_at<=$3))
   OR ($4='project' AND l.kind='decision' AND EXISTS(
    SELECT FROM mn_decisions d WHERE d.workspace_id=$1 AND d.id=l.id AND d.scope_id=$2 AND d.updated_at<=$3))
   OR EXISTS(SELECT FROM notes n WHERE n.meeting_id::text=v.id AND n.item_id=l.id AND n.item_kind=l.kind AND
     (($4='organization' AND $2::uuid::text IN (n.request->>'commissionerId',n.request->>'executorId'))
     OR ($4='project' AND n.scope_id=$2))))
 ORDER BY l.kind,l.id) AS related,coalesce(v.meeting_date,a.created_at) AS "observedAt",
 s.id AS "projectId",s.name AS project,b.bound_at AS "projectFrom",
 CASE WHEN b.bound_by IS NOT NULL THEN 'confirmed' WHEN b.scope_id IS NOT NULL THEN 'inferred' END AS "projectState",
 EXISTS(SELECT FROM mn_meeting_participants p WHERE p.meeting_id=v.id AND p.confirmed_person_id=$2 AND p.status='confirmed'
 AND coalesce(p.confirmed_at,p.created_at)<=$3) AS participant,
 ARRAY(SELECT DISTINCT r.role_label FROM mn_role_trajectory_points r WHERE r.meeting_id::text=v.id AND r.person_id=$2 AND r.detected_at<=$3
 AND (r.scope_id IS NULL OR r.scope_id=s.id)) AS roles,
 ARRAY(SELECT jsonb_build_object('id',n.id,'version',n.version,'itemId',n.item_id,'itemKind',n.item_kind,'anchors',n.source->'anchors',
 'from',n.request->>'validFrom','until',n.request->>'validUntil','boundary',n.request->>'boundary','handoverAt',n.request->>'handoverAt','commissioner',n.commissioner,'executor',n.executor,'state','confirmed')
 FROM notes n WHERE n.meeting_id::text=v.id AND ($4<>'organization' OR $2::uuid::text IN (n.request->>'commissionerId',n.request->>'executorId')) ORDER BY n.created_at) AS notes
 FROM v_mn_meeting v JOIN assets a ON a.workspace_id=$1 AND a.id=v.id AND ${visibleAsset('a')}
 LEFT JOIN (mn_scope_members b JOIN mn_scopes s ON s.workspace_id=$1 AND s.id=b.scope_id AND s.status='active' AND s.kind='project')
 ON b.workspace_id=$1 AND b.meeting_id::text=v.id AND b.bound_at<=$3
 WHERE v.workspace_id=$1 AND coalesce(v.meeting_date,a.created_at)<=$3 AND a.created_at<=$3 AND (
 ($4='project' AND s.id=$2) OR
 ($4='organization' AND EXISTS (SELECT FROM notes n WHERE n.meeting_id::text=v.id AND $2::uuid::text IN (n.request->>'commissionerId',n.request->>'executorId'))) OR
 ($4='person' AND (EXISTS (SELECT FROM mn_meeting_participants p WHERE p.meeting_id=v.id AND p.confirmed_person_id=$2)
 OR EXISTS (SELECT FROM mn_role_trajectory_points r WHERE r.meeting_id::text=v.id AND r.person_id=$2)
 OR EXISTS (SELECT FROM mn_commitments c WHERE c.workspace_id=$1 AND c.meeting_id::text=v.id
    AND c.person_id=$2 AND c.updated_at<=$3 AND c.node_status='active' AND c.retracted_at IS NULL
    AND c.confidentiality IN ('public','internal')))))
 ORDER BY "observedAt" DESC,v.id`,
    [ws, id, asOf, kind],
  );
  const events = result.rows
    .filter((r) =>
      kind === 'person'
        ? r.participant || r.roles.length || r.related.length
        : kind === 'project'
          ? r.projectId === id
          : r.notes.length,
    )
    .map(({ participant, roles, ...row }) => ({
      ...row,
      state:
        kind === 'person'
          ? participant
            ? 'confirmed'
            : 'inferred'
          : kind === 'project'
            ? row.projectState
            : 'confirmed',
      roles: kind === 'person' ? roles.map((label: string) => ({ label, state: 'inferred' })) : [],
    }));
  const project = await sourceProjection(db, ws);
  return { ...subject, identity:project(kind,id,subject.name,subject.aliases ?? []), kind, asOf, events };
}

export async function subjectDirectory(
  db: SuggestDb,
  ws: string,
  query: { kind: keyof typeof subjects; q: string; limit: number; offset: number },
) {
  const { kind, q, limit, offset } = query;
  const result = await db.query(
    `WITH matches AS (
 SELECT id,name,coalesce(aliases,'{}') as aliases FROM (${subjects[kind]}) subjects
 WHERE $2='' OR strpos(lower(name),lower($2))>0 OR EXISTS(
 SELECT FROM unnest(aliases) a WHERE strpos(lower(a),lower($2))>0))
 SELECT count(*)::int AS total, ARRAY(SELECT to_jsonb(m) FROM matches m ORDER BY name,id LIMIT $3 OFFSET $4) AS items FROM matches`,
    [ws, q, limit, offset],
  );
  const {total,items} = result.rows[0];
  const project = await sourceProjection(db, ws);
  return { total, items: items.map((item:{id:string;name:string;aliases:string[]}) => ({
    ...item, identity:project(kind,item.id,item.name,item.aliases),
  })), kind, limit, offset };
}
