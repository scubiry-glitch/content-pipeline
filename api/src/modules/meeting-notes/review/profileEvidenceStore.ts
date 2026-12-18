import type { DatabaseAdapter } from '../types.js';
import { prepareSources, projectProfileEvidence, type EvidenceAsset, type History, type LiveEvidence } from './profileEvidence.js';

export interface EvidencePerson {
  id: string; canonical_name: string; aliases: string[]; role: string | null; org: string | null;
  person_kind: string | null; history: History | null; live: LiveEvidence[];
}

export async function evidenceDirectory(db: DatabaseAdapter, workspaceId: string, personId?: string): Promise<EvidencePerson[]> {
  const res = await db.query(
    `SELECT p.id::text, p.canonical_name, p.aliases, p.role, p.org, p.metadata->>'person_kind' AS person_kind,
            p.metadata->'nameRepairProfile' AS history
       FROM mn_people p WHERE p.workspace_id = $1::uuid AND ($2::uuid IS NULL OR p.id = $2::uuid)`,
    [workspaceId, personId ?? null]);
  const live = await db.query(
    `SELECT mp.confirmed_person_id::text AS person, mp.id::text, mp.meeting_id AS "meetingId", mp.raw_label AS label,
            mp.metadata->'identityEvidence' AS evidence
       FROM mn_meeting_participants mp JOIN assets a ON a.id = mp.meeting_id
      WHERE a.workspace_id = $1::uuid AND mp.status = 'confirmed' AND mp.metadata ? 'identityEvidence'
        AND mp.confirmed_person_id::text = mp.metadata->'identityEvidence'->>'personId'
        AND ($2::uuid IS NULL OR mp.confirmed_person_id = $2::uuid)`, [workspaceId, personId ?? null]);
  const byPerson = new Map<string, LiveEvidence[]>();
  for (const row of live.rows) {
    const list = byPerson.get(row.person) ?? [];
    list.push(row as LiveEvidence);
    byPerson.set(row.person, list);
  }
  return res.rows.map(p => ({ ...p, aliases: p.aliases ?? [], live: byPerson.get(p.id) ?? [] } as EvidencePerson));
}

export async function loadProfileEvidence(db: DatabaseAdapter, workspaceId: string, people: EvidencePerson[], withAttendance = false) {
  const ids = new Set<string>();
  for (const p of people) {
    for (const fact of p.history?.facts ?? []) for (const ref of fact.evidence) ids.add(ref.meetingId);
    for (const row of p.live) ids.add(row.meetingId);
    if (withAttendance) for (const m of p.history?.confirmedMeetings ?? []) for (const ref of m.locations) ids.add(ref.meetingId);
  }
  const personIds = withAttendance ? people.map(p => p.id) : [];
  const assets: EvidenceAsset[] = [];
  if (ids.size || personIds.length) {
    const res = await db.query(
      `SELECT a.id, COALESCE(NULLIF(a.title,''),'未命名会议') AS title, COALESCE(a.content, '') AS content,
              COALESCE(substring(a.title from '^(\\d{4}-\\d{2}-\\d{2})'), left(a.metadata->>'meeting_date',10),
                       left(a.metadata->>'occurred_at',10)) AS date,
              COALESCE((SELECT jsonb_agg(jsonb_build_object('id',mp.id,'label',mp.raw_label,'personId',mp.confirmed_person_id,
                       'status',mp.status) ORDER BY mp.raw_label) FROM mn_meeting_participants mp WHERE mp.meeting_id = a.id), '[]') AS bindings
         FROM assets a WHERE a.workspace_id = $1::uuid AND NOT a.is_deleted AND (a.id = ANY($2::text[]) OR a.id IN (
           SELECT mp.meeting_id FROM mn_meeting_participants mp WHERE mp.confirmed_person_id = ANY($3::uuid[]) AND mp.status = 'confirmed'))`,
      [workspaceId, [...ids], personIds]);
    assets.push(...res.rows as EvidenceAsset[]);
  }
  const sources = prepareSources(assets);
  return new Map(people.map(p => [p.id, projectProfileEvidence(p.id, p.history, p.live, sources, withAttendance)]));
}
