import type { SuggestDb } from './suggestRepository.js';
import { effectiveDecisions, meetingItems, orgsSql } from './followFacts.js';
import { reportedItems } from '../l3/continuity.js';
import { snapshots } from './reviewRead.js';
import { ReviewError } from './decision.js';

export async function followUp(
  db: SuggestDb,
  ws: string,
  id: string,
  scope: string | null,
  commitmentId?: string,
) {
  const [meeting] = await snapshots(db, ws, id);
  if (!meeting || (scope && !meeting.bindings.some((b) => b.scopeId === scope)))
    throw new ReviewError(404, 'NOT_FOUND');
  const items = (await meetingItems(db, ws, id)).filter(
    (i) => !commitmentId || (i.kind === 'commitment' && i.id === commitmentId),
  );
  if (commitmentId && !items.length) throw new ReviewError(404, 'NOT_FOUND');
  const references = await links(db, ws, scope, items);
  if (commitmentId)
    return { items, references, decisions: [], notes: [], people: [], organizations: [], projects: [] };
  const people = (
    await db.query(
      `SELECT DISTINCT p.id,p.canonical_name AS name FROM mn_people p
 JOIN mn_meeting_participants x ON x.confirmed_person_id=p.id AND x.status='confirmed'
 WHERE p.workspace_id=$1 AND x.meeting_id=$2 AND p.metadata->>'is_person' IS DISTINCT FROM 'false'
 AND coalesce(p.metadata->>'person_kind','person')='person' ORDER BY name,p.id`,
      [ws, id],
    )
  ).rows;
  const organizations = (await db.query(orgsSql + ' ORDER BY e.name,e.id', [ws])).rows;
  const decisions = (
    await db.query(effectiveDecisions + ' AND d.meeting_id=$2 ORDER BY d.seq DESC', [ws, id])
  ).rows.map(({ id, name, kind, scope_id, effective, created_at }) => ({
    id,
    name,
    kind,
    scopeId: scope_id,
    effective,
    createdAt: created_at,
  }));
  const notes = (
    await db.query(
      `SELECT id,decision_id AS "decisionId",version,request,created_at AS "createdAt",source FROM mn_scope_clarifications
 WHERE workspace_id=$1 AND decision_id=ANY($2::uuid[]) ORDER BY version DESC`,
      [ws, decisions.filter((d) => d.effective).map((d) => d.id)],
    )
  ).rows.filter((n) => items.some((i) => i.kind === n.request.itemKind && i.id === n.request.itemId));
  return {
    items,
    reports:await reportedItems(db,ws,id,scope),
    decisions,
    notes,
    people,
    organizations,
    projects: meeting.bindings.filter((b) => b.kind === 'project').map((b) => ({ id: b.scopeId, name: b.name })),
    references,
  };
}

export async function links(db: SuggestDb, ws: string, scope: string | null, items: { kind: string; id: string }[]) {
  let references = null;
  if (items.length) {
    await db.query('SAVEPOINT ledger_links');
    try {
      const { readLedgerReferences } = await import('../../content-library/index.js');
      references = await readLedgerReferences(
        db,
        ws,
        scope,
        items.map((i) => i.kind + ':' + i.id),
      );
    } catch {
      await db.query('ROLLBACK TO SAVEPOINT ledger_links');
    }
    await db.query('RELEASE SAVEPOINT ledger_links');
  } else references = [];
  return references;
}
