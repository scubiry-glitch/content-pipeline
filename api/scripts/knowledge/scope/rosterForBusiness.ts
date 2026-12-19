import { subjectDirectory, type Subject } from '../../../src/kernel/registry/index.js';
import {
  prepareSources,
  projectProfileEvidence,
  type LiveEvidence,
  type History,
} from '../../../src/modules/meeting-notes/review/profileEvidence.js';
import type { BusinessMeeting } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import type { SuggestDb } from '../../../src/modules/meeting-notes/scope/suggestRepository.js';

// Scope consumes the resolved actor IDs from Stage. Never resolve a name a second time or import a twin roster.
export async function rosterForBusiness(db: SuggestDb, ws: string, meetings: BusinessMeeting[]) {
  const actorIds = [...new Set(meetings.flatMap((m) => m.nodes.flatMap((n) => (n.actor ? [n.actor] : []))))];
  const people = new Map<string, { kind: string | null; history: History | null }>();
  const identities: Subject[] = [];
  const bindings = new Map<string, LiveEvidence[]>();
  if (actorIds.length) {
    const directory = await db.query(
      `SELECT p.id::text AS id,p.canonical_name AS name,p.aliases,p.metadata->>'person_kind' AS kind,
       p.metadata->'nameRepairProfile' AS history FROM mn_people p
       WHERE p.workspace_id=$1 AND p.id=ANY($2::uuid[]) AND (p.metadata->>'is_person') IS DISTINCT FROM 'false'`,
      [ws, actorIds],
    );
    for (const row of directory.rows) {
      people.set(row.id, row);
      if (row.kind === 'person' || !row.kind)
        identities.push({
          workspaceId: ws,
          kind: 'person',
          id: row.id,
          name: row.name ?? '',
          aliases: row.aliases ?? [],
        });
    }
    const entries = await db.query(
      `SELECT e.id::text AS id,e.name,e.role,
     ARRAY(SELECT a.alias FROM kernel_registry_aliases a WHERE a.workspace_id=$1 AND a.entry_id=e.id) AS aliases
     FROM kernel_registry_entries e WHERE e.workspace_id=$1 AND e.kind='entity'
     AND e.role IN ('company','org','organization','project') AND e.state='confirmed'`,
      [ws],
    );
    for (const e of entries.rows)
      if (e.role)
        identities.push({
          workspaceId: ws,
          kind: e.role === 'org' ? 'organization' : e.role,
          id: e.id,
          name: e.name,
          aliases: e.aliases ?? [],
        });
    const confirmed = await db.query(
      `SELECT b.meeting_id AS "meetingId", b.id::text AS id,b.raw_label AS label,
       b.confirmed_person_id::text AS person,b.metadata->'identityEvidence' AS evidence
       FROM mn_meeting_participants b JOIN assets a ON a.id=b.meeting_id AND a.workspace_id=$1
       JOIN mn_people p ON p.id=b.confirmed_person_id AND p.workspace_id=$1
       WHERE b.meeting_id=ANY($2::text[]) AND b.status='confirmed' AND b.confirmed_person_id=ANY($3::uuid[])
       AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE AND a.confidentiality IN ('public','internal')
       AND a.metadata->>'archived' IS DISTINCT FROM 'true'`,
      [ws, meetings.map((m) => m.id), actorIds],
    );
    for (const row of confirmed.rows) {
      const key = row.meetingId + ':' + row.person;
      if (!bindings.has(key)) bindings.set(key, []);
      bindings.get(key)!.push(row);
    }
  }
  const directory = subjectDirectory(ws, identities);
  let dropped = 0,
    changed = 0,
    verifiedOrganizations = 0;
  const docs = meetings.map((m) => {
    const accepted = new Map<string, string[]>();
    for (const n of m.nodes) {
      if (!n.actor || accepted.has(n.actor)) continue;
      const person = people.get(n.actor);
      const rows = bindings.get(m.id + ':' + n.actor) ?? [];
      if (!person || !directory.get('person', n.actor) || (!person.kind && !rows.length)) continue;
      const units = new Set<string>();
      if (rows.length && n.actor) {
        const id = n.actor;
        // Only this meeting's original source and current confirmed bindings may prove its affiliation.
        const sources = prepareSources([
          {
            id: m.id,
            title: m.title,
            date: null,
            content: m.text,
            bindings: rows.map((r) => ({ id: r.id, label: r.label, personId: id, status: 'confirmed' })),
          },
        ]);
        const live = rows.filter((r) => Array.isArray(r.evidence?.facts));
        const evidence = projectProfileEvidence(id, person.history, live, sources, false);
        for (const f of evidence.facts) if (f.field === '单位' && f.state === 'verified') units.add(f.value);
      }
      accepted.set(n.actor, units.size === 1 ? [...units] : []);
    }
    const organizations = new Set<string>();
    let filtered = false;
    const nodes = m.nodes.map((n) => {
      if (!n.actor) return n;
      const org = accepted.get(n.actor);
      if (org) {
        if (n.kind === 'mn.commitment') for (const unit of org) organizations.add(unit);
        const institution = org[0] && directory.resolve('institution', org[0]);
        return { ...n, organization: institution ? institution.name : undefined };
      }
      if (n.kind === 'mn.commitment') {
        dropped++;
        filtered = true;
      }
      return { ...n, actor: undefined };
    });
    if (filtered) changed++;
    if (organizations.size) verifiedOrganizations++;
    return { ...m, nodes, organizations: [...organizations] };
  });
  return { docs, stats: { dropped, changed, verifiedOrganizations } };
}
