import type { DatabaseAdapter } from '../types.js';
import { isLikelyNonPerson, legacyNormalizeName } from '../parse/participantExtractor.js';
import { captureBindingEvidence, readIdentitySource, rosterEntries } from './identitySource.js';

/** Analysis contributes observed labels. Only a confirmation for this exact source can contribute profile facts. */
export async function observeIdentitySource(db: DatabaseAdapter, workspaceId: string, meetingId: string, content: string) {
  const doc = readIdentitySource(content);
  const labels = new Map<string, string>();
  for (const label of [...rosterEntries(doc.lines).map(r => r.name), ...doc.speech.map(s => s.speaker)]) {
    const key = legacyNormalizeName(label);
    if (key && !isLikelyNonPerson(key) && label.length <= 80 && !labels.has(key)) labels.set(key, label);
  }
  if (!labels.size) return;
  const rows = [...labels].map(([key, label]) => ({ key, label, kind:
    /^(说话人|发言人|speaker)\s*(?:\d+|[a-z])$/iu.test(key) ? 'generic_asr' : 'named' }));
  await db.query(
    `INSERT INTO mn_meeting_participants (meeting_id, raw_label, normalized_label, label_kind, metadata)
      SELECT a.id, r.label, r.key, r.kind, jsonb_build_object('source','identity_source','observedHash',$4::text)
        FROM assets a CROSS JOIN jsonb_to_recordset($3::jsonb) AS r(key text,label text,kind text)
       WHERE a.workspace_id = $1::uuid AND a.id = $2 AND sha256(convert_to(COALESCE(a.content,''),'UTF8')) = decode($4,'hex')
      ON CONFLICT (meeting_id, normalized_label) DO NOTHING`, [workspaceId, meetingId, JSON.stringify(rows), doc.hash]);
  // Earlier reviewed bindings may predate identityEvidence. Reuse only an attested
  // version and person. A new edition requires another confirmation.
  const existing = await db.query(
    `SELECT mp.id, mp.raw_label, p.id AS person, p.canonical_name
       FROM mn_meeting_participants mp JOIN assets a ON a.id = mp.meeting_id
       JOIN mn_people p ON p.id = mp.confirmed_person_id AND p.workspace_id = a.workspace_id
      WHERE a.workspace_id = $1::uuid AND a.id = $2 AND mp.status = 'confirmed' AND NOT (mp.metadata ? 'identityEvidence')
        AND mp.metadata->'nameRepairReview'->>'sourceHash' = $3
        AND mp.metadata->'nameRepairReview'->'proof'->>'target' = p.id::text`, [workspaceId, meetingId, doc.hash]);
  for (const r of existing.rows) {
    const evidence = captureBindingEvidence(doc, r.raw_label, r.canonical_name, r.person);
    if (!evidence.facts.length) continue;
    await db.query(
      `UPDATE mn_meeting_participants mp SET metadata = mp.metadata || jsonb_build_object('identityEvidence',$5::jsonb)
         FROM assets a WHERE a.workspace_id = $1::uuid AND a.id = $2 AND mp.meeting_id = a.id AND mp.id = $3::uuid
          AND mp.confirmed_person_id = $4::uuid AND mp.status = 'confirmed' AND NOT (mp.metadata ? 'identityEvidence')
          AND sha256(convert_to(COALESCE(a.content,''),'UTF8')) = decode($6,'hex')`,
      [workspaceId, meetingId, r.id, r.person, JSON.stringify(evidence), doc.hash]);
  }
}
