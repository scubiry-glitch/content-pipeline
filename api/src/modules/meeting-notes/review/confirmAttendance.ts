import type { DatabaseAdapter } from '../types.js';
import { legacyNormalizeName } from '../parse/participantExtractor.js';
import { rankMeetingCandidates } from './profileCandidates.js';
import { captureBindingEvidence, type readIdentitySource } from './identitySource.js';

/** An attendance confirmation gets a named roster row. The recording channel stays open for segment review. */
export async function confirmAttendance(db: DatabaseAdapter, workspaceId: string, meetingId: string, participantId: string,
  label: string, person: { id: string; name: string }, source: ReturnType<typeof readIdentitySource>, date: string | null = null) {
  const key = legacyNormalizeName(person.name);
  if (key === legacyNormalizeName(label)) throw Object.assign(new Error('该标签已是本人姓名'), { code: 'USE_NAMED_BINDING' });
  const candidates = await rankMeetingCandidates(db, workspaceId, { id: meetingId, title: '', date, doc: source },
    [{ id: participantId, raw_label: label, normalized_label: legacyNormalizeName(label) }]);
  const candidate = candidates.get(participantId)?.find(c => c.person.id === person.id);
  const lines = candidate?.sources.find(s => s.meetingId === meetingId)?.excerpts.map(e => e.line) ?? [];
  if (!lines.length) throw Object.assign(new Error('本声道缺少可定位的自报姓名或点名交接'), { code: 'ATTENDANCE_SOURCE_REQUIRED' });
  const evidence = captureBindingEvidence(source, label, person.name, person.id);
  evidence.lines = [...new Set(lines)];
  const result = await db.query(
    `INSERT INTO mn_meeting_participants AS mp (meeting_id, raw_label, normalized_label, label_kind,
        confirmed_person_id, status, confirmed_at, metadata)
      SELECT a.id, $3, $4, 'named', $5::uuid, 'confirmed', now(),
        jsonb_build_object('source','attendance_review','sourceParticipantId',$6::text,'identityEvidence',$7::jsonb)
        FROM assets a WHERE a.workspace_id = $1::uuid AND a.id = $2
          AND sha256(convert_to(COALESCE(a.content,''),'UTF8')) = decode($8,'hex')
      ON CONFLICT (meeting_id, normalized_label) DO UPDATE SET confirmed_person_id=EXCLUDED.confirmed_person_id,
        status='confirmed', confirmed_at=now(), updated_at=now(), metadata=mp.metadata || EXCLUDED.metadata
        WHERE mp.status='pending'
      RETURNING id`, [workspaceId, meetingId, person.name, key, person.id, participantId, JSON.stringify(evidence), source.hash]);
  if (result.rows.length) return String(result.rows[0].id);
  const prior = await db.query(
    `SELECT mp.id FROM mn_meeting_participants mp JOIN assets a ON a.id=mp.meeting_id
      WHERE a.workspace_id=$1::uuid AND a.id=$2 AND mp.normalized_label=$3
        AND mp.status='confirmed' AND mp.confirmed_person_id=$4::uuid`, [workspaceId, meetingId, key, person.id]);
  if (prior.rows.length) return String(prior.rows[0].id);
  throw Object.assign(new Error('该姓名已有其他复核结论，请先核对名册'), { code: 'ATTENDANCE_CONFLICT' });
}
