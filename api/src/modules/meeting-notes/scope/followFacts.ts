import type { SuggestDb } from './suggestRepository.js';
import { visibleAsset } from './visibility.js';
import { ReviewError } from './decision.js';

// A historical receipt is not proof that the relationship is still effective.
// Match both the original target and the binding generation, including after unbind / rebind.
export const effectiveDecisions = `
 SELECT d.id,d.workspace_id,d.meeting_id,d.action,d.kind,d.created_at,t.scope_id,s.name,
 (s.id IS NOT NULL AND b.scope_id IS NOT NULL AND EXISTS (
  SELECT FROM jsonb_array_elements(d.response->'bindings') old
  WHERE old->>'scopeId'=b.scope_id::text AND (old->>'boundAt')::timestamptz=b.bound_at)
  AND NOT EXISTS (SELECT FROM mn_scope_decisions newer WHERE newer.workspace_id=d.workspace_id
   AND newer.meeting_id=d.meeting_id AND newer.seq>d.seq AND newer.action IN ('assign','replace','accept')
   AND coalesce(newer.request->>'scopeId',newer.evidence#>>'{suggestions,0,scopeId}')=t.scope_id::text)
 ) AS effective
 FROM mn_scope_decisions d
 JOIN v_mn_meeting v ON v.workspace_id=d.workspace_id AND v.id=d.meeting_id::text
 JOIN assets a ON a.workspace_id=d.workspace_id AND a.id=v.id AND ${visibleAsset('a')}
 CROSS JOIN LATERAL (SELECT coalesce(d.request->>'scopeId',d.evidence#>>'{suggestions,0,scopeId}')::uuid scope_id) t
 LEFT JOIN mn_scopes s ON s.workspace_id=d.workspace_id AND s.id=t.scope_id AND s.kind=d.kind AND s.status='active'
 LEFT JOIN mn_scope_members b ON b.workspace_id=d.workspace_id AND b.meeting_id=d.meeting_id AND b.scope_id=s.id
 WHERE d.workspace_id=$1 AND d.action IN ('assign','replace','accept')`;

export async function decisionFact(db: SuggestDb, ws: string, id: string, lock = false) {
  const row = (await db.query(effectiveDecisions + ' AND d.id=$2' + (lock ? ' FOR SHARE OF a' : ''), [ws, id]))
    .rows[0];
  if (!row) throw new ReviewError(404, 'NOT_FOUND');
  return row;
}

export const ledgerSql = `
 SELECT 'commitment' AS kind,c.id,c.meeting_id,c.text,c.anchor_turns AS anchors,
 coalesce(p.canonical_name,c.raw_name) AS owner,c.due_at AS "dueAt",c.state
 FROM mn_commitments c LEFT JOIN mn_people p ON p.workspace_id=$1 AND p.id=c.person_id
 WHERE c.workspace_id=$1 AND c.node_status='active' AND c.retracted_at IS NULL
 AND c.confidentiality IN ('internal','public')
 UNION ALL
 SELECT 'decision',d.id,d.meeting_id,d.title,d.anchor_turns,NULL,NULL,'current'
 FROM mn_decisions d WHERE d.workspace_id=$1 AND d.node_status='active' AND d.retracted_at IS NULL
 AND d.is_current AND d.superseded_by_id IS NULL AND d.confidentiality IN ('internal','public')`;
export async function meetingItems(db: SuggestDb, ws: string, meeting: string) {
  return (await db.query(`SELECT * FROM (${ledgerSql}) l WHERE meeting_id=$2 ORDER BY kind,id`, [ws, meeting]))
    .rows;
}

export const latestNotes = `
 SELECT DISTINCT ON (n.decision_id,n.item_kind,n.item_id) n.*
 FROM mn_scope_clarifications n WHERE n.workspace_id=$1
 ORDER BY n.decision_id,n.item_kind,n.item_id,n.version DESC`;

export const orgsSql = `SELECT e.id,e.name,ARRAY(SELECT x.alias FROM kernel_registry_aliases x
 WHERE x.workspace_id=$1 AND x.entry_id=e.id ORDER BY x.alias) AS aliases
 FROM kernel_registry_entries e WHERE e.workspace_id=$1 AND e.kind='entity' AND e.role IN ('company','org','organization') AND e.state='confirmed'`;
