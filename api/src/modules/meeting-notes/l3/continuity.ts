import type { SuggestDb } from '../scope/suggestRepository.js';
import { visibleAsset } from '../scope/visibility.js';

export type HistoryKind = 'commitment' | 'decision' | 'assumption';
type Options = { scopeId?: string; limit?: number; offset?: number; asOf?: string; knownAt?: string };

// Both endpoints of a relation must be visible. Scope is an additional filter,
// never a capability. Do not return relation payloads or quoted text to the client.
const meetings = `meetings AS (
 SELECT m.id,m.meeting_date,ARRAY(SELECT DISTINCT s.id FROM mn_scope_members b
 JOIN mn_scopes s ON s.id=b.scope_id AND s.workspace_id=$1 AND s.kind='project' AND s.status='active'
 WHERE b.workspace_id=$1 AND b.meeting_id::text=m.id ORDER BY s.id) AS projects
 FROM v_mn_meeting m JOIN assets a ON a.id=m.id AND a.workspace_id=$1 AND ${visibleAsset('a')}
 WHERE m.workspace_id=$1 AND ($2::uuid IS NULL OR EXISTS (
 SELECT FROM mn_scope_members b JOIN mn_scopes s ON s.id=b.scope_id AND s.workspace_id=$1 AND s.status='active'
 WHERE b.workspace_id=$1 AND b.scope_id=$2 AND b.meeting_id::text=m.id))
)`;
const facts = `facts AS NOT MATERIALIZED (
 SELECT n.*,m.meeting_date,m.projects FROM (
 SELECT 'commitment' AS kind,c.id,c.meeting_id::text mid,c.text,c.anchor_turns AS anchors,c.state::text,
 c.due_at,c.person_id,p.canonical_name AS owner,c.created_at,c.updated_at FROM mn_commitments c
 LEFT JOIN mn_people p ON p.id=c.person_id AND p.workspace_id=$1
 WHERE c.workspace_id=$1 AND c.node_status='active' AND c.retracted_at IS NULL AND c.confidentiality IN ('internal','public')
 UNION ALL
 SELECT 'decision',d.id,d.meeting_id::text,d.title,d.anchor_turns,
 CASE WHEN d.is_current AND d.superseded_by_id IS NULL THEN 'current' ELSE 'superseded' END,
 NULL,NULL,NULL,d.created_at,d.updated_at FROM mn_decisions d WHERE d.workspace_id=$1 AND d.node_status='active'
 AND d.retracted_at IS NULL AND d.confidentiality IN ('internal','public')
 UNION ALL
 SELECT 'assumption',a.id,a.meeting_id::text,a.text,a.anchor_turns,a.verification_state,NULL,NULL,NULL,a.created_at,a.updated_at
 FROM mn_assumptions a WHERE a.workspace_id=$1 AND a.node_status='active' AND a.retracted_at IS NULL
 AND a.confidentiality IN ('internal','public')
 ) n JOIN meetings m ON m.id=n.mid
)`;

const links = `SELECT r.id AS rid,r.rel,r.status,r.updated_at AS "knownAt",coalesce(r.meeting_date,m.meeting_date) AS "effectiveAt",
 m.id AS "reportId",r.evidence->0->>'turn' AS anchor,
 a.id AS src,a.kind AS sk,a.text AS st,a.mid AS sm,b.id AS dst,b.kind AS dk,b.text AS dt,b.mid AS dm,
 b.state,b.anchors,b.person_id,r.attrs->>'new_due' AS "newDue",r.attrs->>'progress' AS progress
 FROM mn_relations r
 JOIN facts b ON b.id=r.dst_id AND r.dst_type='mn.'||b.kind
 LEFT JOIN facts a ON a.id=r.src_id AND r.src_type='mn.'||a.kind
 JOIN meetings m ON m.id=CASE WHEN r.src_type='mn.meeting' THEN r.src_id::text ELSE a.mid END
 WHERE r.workspace_id=$1 AND r.status IN ('active','proposed')
 AND (r.meeting_id IS NULL OR r.meeting_id::text=m.id)
 AND (r.src_type='mn.meeting' OR a.id IS NOT NULL)
 AND ((r.layer='L1' AND b.mid=m.id AND
   ((a.kind='assumption' AND b.kind='decision' AND r.rel='underpins') OR
    (a.kind='commitment' AND b.kind='decision' AND r.rel='implements')))
 OR (r.layer='L2' AND b.mid<>m.id AND m.meeting_date>b.meeting_date
 AND cardinality(m.projects)<=1 AND cardinality(b.projects)<=1 AND (m.projects=b.projects OR
   ($2::uuid IS NULL AND r.src_type='mn.meeting' AND b.kind='commitment' AND cardinality(m.projects)+cardinality(b.projects)=1 AND r.status='active'
    AND EXISTS (SELECT FROM mn_scope_members late WHERE late.workspace_id=$1
      AND late.meeting_id::text IN(m.id,b.mid) AND late.scope_id=ANY(m.projects||b.projects)
      AND late.bound_at>r.created_at))) AND (
   (r.src_type='mn.meeting' AND b.kind='commitment' AND r.rel IN ('progresses','completes','cancels')) OR
   (r.src_type='mn.meeting' AND b.kind='assumption' AND r.rel IN ('confirms','falsifies')) OR
   (a.kind='decision' AND b.kind='decision' AND r.rel IN ('based_on','reaffirms','supersedes')) OR
   (a.kind=b.kind AND r.rel='same_as'))))`;

const turnOf = (value: unknown) =>
  Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
export async function reportedItems(db: SuggestDb, ws: string, meeting: string, scope: string | null) {
  const r = await db.query(
    `WITH ${meetings},${facts} ${links}
 AND r.layer='L2' AND m.id=$3 AND (r.meeting_id=$3::uuid OR r.src_id=$3::uuid)
 ORDER BY b.id,r.status,r.rel,r.id`,
    [ws, scope, meeting],
  );
  return r.rows.map((row) => ({
    id: row.dst,
    kind: row.dk,
    text: row.dt,
    meetingId: row.dm,
    anchors: row.anchors,
    personId: row.person_id,
    turn: turnOf(row.anchor),
    rel: row.rel,
    status: row.status,
    state: row.state,
  }));
}

export async function ledgerHistory(
  db: SuggestDb,
  ws: string,
  kind: HistoryKind,
  id: string,
  options: Options,
) {
  const args = [ws, options.scopeId ?? null, id, kind];
  const item = (
    await db.query(
      `WITH ${meetings},${facts}
 SELECT id,kind,text,mid AS "meetingId",anchors,state,owner,due_at AS "dueAt",meeting_date AS "at"
 FROM facts WHERE id=$3::uuid AND kind=$4`,
      args,
    )
  ).rows[0];
  if (!item) return;
  const limit = options.limit ?? 25;
  const r = await db.query(
    `WITH ${meetings},${facts}, events AS (
 ${links} AND ((r.dst_id=$3::uuid AND b.kind=$4) OR (r.src_id=$3::uuid AND a.kind=$4))
 UNION ALL
 SELECT r.id,CASE WHEN r.rel='progresses' AND r.attrs->>'progress'='0' THEN 'restore' ELSE r.rel END,r.status,r.updated_at,r.meeting_date,NULL,NULL,NULL,NULL,NULL,NULL,
 r.dst_id,'commitment',NULL,NULL,NULL,NULL,NULL,r.attrs->>'new_due',r.attrs->>'progress'
 FROM mn_relations r WHERE r.workspace_id=$1 AND r.dst_id=$3::uuid AND $4='commitment'
 AND r.dst_type='mn.commitment' AND r.src_type='human.review' AND r.created_by='human' AND r.src_id=r.dst_id
 AND r.status='active' AND r.rel IN ('progresses','completes','cancels','slipped'))
 SELECT * FROM events WHERE ($5::timestamptz IS NULL OR "effectiveAt"<=$5)
 AND ($6::timestamptz IS NULL OR "knownAt"<=$6)
 ORDER BY "effectiveAt" DESC NULLS LAST, "knownAt" DESC,rid LIMIT $7 OFFSET $8`,
    [...args, options.asOf ?? null, options.knownAt ?? null, limit + 1, options.offset ?? 0],
  );
  const events = r.rows.slice(0, limit).map((x) => {
    const source = x.src === id && x.sk === kind;
    const target = source ? x.dst : x.src;
    return {
      rel: x.rel,
      status: x.status,
      meetingId: x.reportId,
      turn: turnOf(x.anchor),
      effectiveAt: x.effectiveAt,
      knownAt: x.knownAt,
      newDue: /^\d{4}-\d{2}-\d{2}/.test(x.newDue) ? x.newDue.slice(0, 10) : null,
      progress: /^(0(\.\d+)?|1(\.0+)?)$/.test(x.progress) ? x.progress : null,
      related: target
        ? {
            kind: source ? x.dk : x.sk,
            id: target,
            text: source ? x.dt : x.st,
            meetingId: source ? x.dm : x.sm,
          }
        : null,
    };
  });
  return { snapshot: 'current' as const, item, events, more: r.rows.length > limit };
}

export async function scopeCommitments(
  db: SuggestDb,
  ws: string,
  scope: string,
  query: { personId?: string; state?: string },
) {
  return (
    await db.query(
      `SELECT c.id,c.meeting_id,c.person_id,c.text,c.due_at,c.state,c.progress,c.evidence_refs,
 CASE WHEN c.state='done' THEN 1 WHEN c.progress>1 OR (c.source IS DISTINCT FROM 'staged'
 AND NOT EXISTS (SELECT FROM mn_relations pr WHERE pr.workspace_id=$1 AND pr.dst_type='mn.commitment'
 AND pr.dst_id=c.id AND pr.status='active' AND pr.rel='progresses' AND pr.attrs ? 'progress')) THEN c.progress/100.0 ELSE c.progress END AS progress_ratio,
 c.created_at,c.updated_at,p.canonical_name AS person_name
 FROM mn_commitments c LEFT JOIN mn_people p ON p.workspace_id=$1 AND p.id=c.person_id
 JOIN v_mn_meeting m ON m.workspace_id=$1 AND m.id=c.meeting_id::text
 JOIN assets a ON a.workspace_id=$1 AND a.id=m.id AND ${visibleAsset('a')}
 WHERE c.workspace_id=$1 AND c.node_status='active' AND c.retracted_at IS NULL
 AND c.confidentiality IN ('internal','public') AND EXISTS(
 SELECT FROM mn_scope_members b JOIN mn_scopes s ON s.workspace_id=$1 AND s.id=b.scope_id
 WHERE b.workspace_id=$1 AND b.meeting_id=c.meeting_id AND s.status='active' AND s.id=$2::uuid)
 AND ($3::uuid IS NULL OR c.person_id=$3) AND ($4::text IS NULL OR c.state=$4)
 ORDER BY c.created_at DESC,c.id`,
      [ws, await activeScope(db, ws, scope), query.personId ?? null, query.state ?? null],
    )
  ).rows;
}

export async function activeScope(db: SuggestDb, ws: string, key: string) {
  const matches = await db.query(
    `SELECT id FROM mn_scopes WHERE workspace_id=$1 AND status='active'
 AND (id::text=$2 OR slug=$2) LIMIT 2`,
    [ws, key],
  );
  return matches.rows.length === 1 ? (matches.rows[0].id as string) : null;
}

type Counts = {
  personId: string;
  personName: string;
  total: number;
  done: number;
  slipped: number;
  open: number;
  cancelled: number;
};
export function responsibility(rows: { person_id: string | null; person_name: string; state: string }[]) {
  const people = new Map<string, Counts>();
  let unowned = 0;
  for (const r of rows) {
    if (!r.person_id) {
      unowned++;
      continue;
    }
    const p = people.get(r.person_id) ?? {
      personId: r.person_id,
      personName: r.person_name,
      total: 0,
      done: 0,
      slipped: 0,
      open: 0,
      cancelled: 0,
    };
    p.total++;
    if (r.state === 'done') p.done++;
    else if (r.state === 'slipped') p.slipped++;
    else if (r.state === 'cancelled') p.cancelled++;
    else p.open++;
    people.set(p.personId, p);
  }
  return {
    unowned,
    items: [...people.values()].sort((a, b) => b.total - a.total || a.personId.localeCompare(b.personId)),
  };
}
