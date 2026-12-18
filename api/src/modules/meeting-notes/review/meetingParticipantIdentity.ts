import { companionHints, type CompanionHint } from './companionHints.js';
import { confirmedMatches } from './speakerReuse.js';
import { attachRelatedSpeakers } from './speakerDialogue.js';
import { speakerClues, type SpeakerClue } from './speakerClues.js';
import type { MeetingNotesDeps } from '../types.js';
import { legacyNormalizeName as normalizeName, isLikelyNonPerson } from '../parse/participantExtractor.js';
import { reassignMeetingPerson, type ReassignResult } from './reassignMeetingPerson.js';

import { confirmAttendance } from './confirmAttendance.js';
import { aliasHeaderLine, captureBindingEvidence, readIdentitySource } from './identitySource.js';
import { callSignKeyOf } from '../runs/personMatcher.js';
import { rankMeetingCandidates, type MeetingParticipantCandidate } from './profileCandidates.js';

type ParticipantDeps = Pick<MeetingNotesDeps, 'db'>;
type Db = ParticipantDeps['db'];

type LabelKind = 'generic_asr' | 'named' | 'unknown';
type ParticipantStatus = 'pending' | 'confirmed' | 'rejected';

export type { MeetingParticipantCandidate } from './profileCandidates.js';

export interface MeetingParticipantReviewItem {
  participantId: string;
  rawLabel: string;
  normalizedLabel: string;
  updatedAt: string | null;
  sourceVersion: string | null;
  clues?: SpeakerClue[];
  companions?: CompanionHint[];
  canLearnAlias: boolean;
  sourceObservation: boolean;
  labelKind: LabelKind;
  role: string | null;
  occurrences: number;
  status: ParticipantStatus;
  confirmedPerson: {
    id: string;
    canonicalName: string;
    role: string | null;
    org: string | null;
    personKind: string | null;
  } | null;
  candidates: MeetingParticipantCandidate[];
  needsReview: boolean;
}

export interface ObserveParticipantInput {
  rawLabel: string;
  role?: string | null;
  source?: string;
  occurrenceDelta?: number;
  metadata?: Record<string, unknown>;
}

export interface ConfirmParticipantBindingResult {
  participantId: string;
  meetingId: string;
  target: {
    id: string;
    canonicalName: string;
  };
  reassigned: ReassignResult[];
  affectedTensionCount: number;
}

function classifyLabel(rawLabel: string): LabelKind | null {
  const normalized = normalizeName(rawLabel);
  if (!normalized) return null;
  if (isLikelyNonPerson(normalized)) return null;
  if (/^(说话人|speaker)\s*(?:[0-9]+|[a-z])$/i.test(normalized)) return 'generic_asr';
  return /^[一-龥a-zA-Z][一-龥a-zA-Z0-9·.\-\s]{0,40}$/.test(normalized) ? 'named' : 'unknown';
}

function mergeMetadata(prev: unknown, next?: Record<string, unknown>): Record<string, unknown> {
  const base = prev && typeof prev === 'object' && !Array.isArray(prev) ? prev as Record<string, unknown> : {};
  return next ? { ...base, ...next } : base;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

async function confirmedMapForMeeting(db: Db, meetingId: string): Promise<Map<string, string>> {
  const r = await db.query(
    `SELECT normalized_label, confirmed_person_id::text AS person_id
       FROM mn_meeting_participants
      WHERE meeting_id = $1
        AND status = 'confirmed'
        AND confirmed_person_id IS NOT NULL`,
    [meetingId],
  );
  return new Map((r.rows ?? []).map((x: any) => [String(x.normalized_label), String(x.person_id)]));
}

async function syncParticipantOverride(
  db: Db,
  meetingId: string,
  rawLabel: string,
  targetPersonId: string,
  canonicalName: string,
  workspaceId: string,
  sourceObservation: boolean,
): Promise<void> {
  const asset = await db.query(`SELECT metadata FROM assets WHERE id::text = $1 AND workspace_id = $2 LIMIT 1`, [meetingId, workspaceId]);
  const metadata = asset.rows[0]?.metadata && typeof asset.rows[0].metadata === 'object'
    ? asset.rows[0].metadata as Record<string, unknown>
    : {};
  const participants = Array.isArray(metadata.participants)
    ? metadata.participants.map((participant: any) => {
      const participantLabel = typeof participant === 'string' ? participant : String(participant?.rawLabel ?? participant?.name ?? '');
      if (normalizeName(participantLabel) !== normalizeName(rawLabel)) return participant;
      return {
        ...(typeof participant === 'object' && participant ? participant : {}),
        id: targetPersonId,
        name: canonicalName,
        rawLabel,
        confirmedPersonId: targetPersonId,
      };
    })
    : sourceObservation ? [] : metadata.participants;
  if (sourceObservation && Array.isArray(participants) && !participants.some(p =>
    p?.rawLabel === rawLabel || p?.confirmedPersonId === targetPersonId || p?.id === targetPersonId || p === canonicalName)) {
    participants.push({ id: targetPersonId, name: canonicalName, rawLabel, confirmedPersonId: targetPersonId });
  }
  await db.query(
    `UPDATE assets SET metadata = jsonb_set(
        jsonb_set(
          COALESCE(metadata,'{}'::jsonb),
          ARRAY['participantOverrides'],
          COALESCE(metadata->'participantOverrides','{}'::jsonb) || jsonb_build_object($2::text, $3::text),
          true
        ),
        ARRAY['participants'],
        COALESCE($4::jsonb, metadata->'participants', '[]'::jsonb),
        true
      ) WHERE id::text = $1 AND workspace_id = $5`,
    [meetingId, rawLabel, targetPersonId, participants ? JSON.stringify(participants) : null, workspaceId],
  );
}

async function resolveMatchingUnresolvedIds(db: Db, meetingId: string, normalizedLabel: string): Promise<string[]> {
  const r = await db.query(
    `SELECT id::text AS id FROM mn_unresolved_mentions
      WHERE meeting_id::text = $1 AND normalized_name = $2 AND status <> 'resolved'`,
    [meetingId, normalizedLabel],
  );
  return (r.rows ?? []).map((x: any) => String(x.id));
}

async function markUnresolvedResolved(db: Db, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await db.query(`UPDATE mn_unresolved_mentions SET status = 'resolved' WHERE id = ANY($1::uuid[])`, [ids]);
}

async function findSourcePersonId(db: Db, meetingId: string, rawLabel: string, normalizedLabel: string, targetPersonId: string): Promise<string | null> {
  const direct = await db.query(
    `SELECT id::text AS id
       FROM mn_people
      WHERE id <> $4::uuid
        AND workspace_id = (SELECT workspace_id FROM assets WHERE id::text = $1 LIMIT 1)
        AND (
          canonical_name = $2 OR $2 = ANY(aliases)
          OR canonical_name = $3 OR $3 = ANY(aliases)
        )
      LIMIT 1`,
    [meetingId, rawLabel, normalizedLabel, targetPersonId],
  );
  return direct.rows[0]?.id ?? null;
}

export async function observeMeetingParticipants(
  deps: ParticipantDeps,
  meetingId: string,
  participants: ObserveParticipantInput[],
): Promise<void> {
  for (const p of participants) {
    const rawLabel = String(p.rawLabel ?? '').trim();
    if (!rawLabel) continue;
    const normalizedLabel = normalizeName(rawLabel);
    const labelKind = classifyLabel(rawLabel);
    if (!normalizedLabel || !labelKind) continue;
    const mergedMeta = mergeMetadata({ source: p.source ?? 'observe' }, p.metadata);
    await deps.db.query(
      `INSERT INTO mn_meeting_participants
         (meeting_id, raw_label, normalized_label, label_kind, role, occurrences, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       ON CONFLICT (meeting_id, normalized_label)
       DO UPDATE SET
         raw_label = CASE WHEN mn_meeting_participants.status = 'pending' THEN EXCLUDED.raw_label ELSE mn_meeting_participants.raw_label END,
         role = COALESCE(mn_meeting_participants.role, EXCLUDED.role),
         label_kind = EXCLUDED.label_kind,
         occurrences = mn_meeting_participants.occurrences + EXCLUDED.occurrences,
         metadata = CASE WHEN mn_meeting_participants.status = 'pending'
           THEN COALESCE(mn_meeting_participants.metadata, '{}'::jsonb) || EXCLUDED.metadata
           ELSE mn_meeting_participants.metadata END,
         updated_at = NOW()`,
      [meetingId, rawLabel, normalizedLabel, labelKind, p.role ?? null, Math.max(1, p.occurrenceDelta ?? 1), JSON.stringify(mergedMeta)],
    );
  }
}

export async function resolveConfirmedMeetingParticipant(
  deps: ParticipantDeps,
  meetingId: string,
  rawLabel: string,
): Promise<string | null> {
  const normalized = normalizeName(rawLabel);
  if (!normalized) return null;
  const mapping = await confirmedMapForMeeting(deps.db, meetingId);
  return mapping.get(normalized) ?? null;
}

export async function listMeetingParticipantReview(
  deps: ParticipantDeps,
  meetingId: string,
  workspaceId: string | null = null,
): Promise<MeetingParticipantReviewItem[]> {
  const r = await deps.db.query(
    `SELECT mp.id::text AS id,
            mp.raw_label,
            mp.normalized_label,
            mp.label_kind,
            mp.role,
            mp.occurrences, mp.updated_at, (mp.metadata ? 'observedHash' OR mp.metadata->>'source' = 'attendance_review') AS source_observation,
            CASE WHEN mp.status='confirmed' AND mp.metadata->>'source'='attendance_review'
              THEN mp.metadata->>'sourceParticipantId' END AS source_id,
            mp.metadata->'identityEvidence' AS evidence, p.aliases AS aliases,
            mp.status,
            p.id::text AS confirmed_person_id,
            p.canonical_name,
            p.role AS confirmed_role,
            p.org AS confirmed_org,
            p.metadata->>'person_kind' AS confirmed_kind
       FROM mn_meeting_participants mp
       JOIN assets a ON a.id = mp.meeting_id
       LEFT JOIN mn_people p ON p.id = mp.confirmed_person_id AND p.workspace_id = a.workspace_id
      WHERE mp.meeting_id = $1 AND ($2::uuid IS NULL OR a.workspace_id = $2::uuid)
      ORDER BY mp.occurrences DESC, mp.created_at ASC`,
    [meetingId, workspaceId],
  );
  const pending = r.rows.filter(row => (row.status ?? 'pending') === 'pending');
  let ranked = new Map<string, MeetingParticipantCandidate[]>();
  let source: ReturnType<typeof readIdentitySource> | undefined;
  if (pending.length || r.rows.some(row => row.status === 'confirmed')) {
    const asset = await deps.db.query(
      `SELECT id, workspace_id, title, content, COALESCE(substring(title from '^([0-9]{4}-[0-9]{2}-[0-9]{2})'),
              left(metadata->>'meeting_date',10), left(metadata->>'occurred_at',10)) AS date
         FROM assets WHERE id = $1 AND ($2::uuid IS NULL OR workspace_id = $2::uuid)`, [meetingId, workspaceId]);
    const meeting = asset.rows[0];
    if (meeting?.workspace_id) {
      source = readIdentitySource(meeting.content ?? '');
      if (pending.length) ranked = await rankMeetingCandidates(deps.db, meeting.workspace_id,
        { id: meetingId, title: meeting.title || '未命名会议', date: meeting.date, doc: source }, pending);
    }
  }
  if (workspaceId && source && pending.length) {
    const reused = await confirmedMatches(deps.db, workspaceId, meetingId, source, pending.map(r => r.raw_label));
    for (const row of pending) {
      const match = reused.get(row.raw_label);
      if (!match) continue;
      const existing = ranked.get(row.id) ?? [];
      const same = existing.find(c => c.person.id === match.candidate.person.id);
      if (same) {
        same.reasons.push(...match.candidate.reasons);
        same.sources.push(...match.candidate.sources.filter(s => !same.sources.some(old => old.meetingId === s.meetingId)));
      } else {
        ranked.set(row.id, [...existing, match.candidate].sort((a,b) => b.score-a.score).slice(0,3));
      }
    }
  }
  const items: MeetingParticipantReviewItem[] = [];
  for (const row of r.rows ?? []) {
    const status: ParticipantStatus = row.status ?? 'pending';
    const candidates = ranked.get(row.id) ?? [];
    for (const candidate of candidates) {
      if (candidate.attendanceOnly) candidate.attendanceRecorded = r.rows.some(att =>
        att.source_id === row.id && att.confirmed_person_id === candidate.person.id &&
        att.evidence?.personId === candidate.person.id && att.evidence?.sourceHash === source?.hash);
    }
    const hints = source && status !== 'rejected' && !row.source_id ? companionHints(source, row.raw_label) : [];
    items.push({
      participantId: String(row.id),
      rawLabel: String(row.raw_label),
      normalizedLabel: String(row.normalized_label),
      updatedAt: row.updated_at ?? null,
      sourceVersion: source?.hash ?? null,
      companions: hints.filter((h, i) => hints.findIndex(other => other.name === h.name) === i),
      clues: source && status === 'pending' ? speakerClues(source, row.raw_label, row.id, r.rows, !candidates.length) : undefined,
      sourceObservation: row.source_observation === true,
      canLearnAlias: !!source && !!aliasHeaderLine(source, row.raw_label),
      labelKind: (row.label_kind ?? 'unknown') as LabelKind,
      role: row.role ?? null,
      occurrences: Number(row.occurrences ?? 0),
      status,
      confirmedPerson: row.confirmed_person_id ? {
        id: String(row.confirmed_person_id),
        canonicalName: String(row.canonical_name ?? ''),
        role: row.confirmed_role ?? null,
        org: row.confirmed_org ?? null,
        personKind: row.confirmed_kind ?? null,
      } : null,
      candidates,
      needsReview: status === 'pending',
    });
  }
  if (workspaceId) await attachRelatedSpeakers(deps.db, workspaceId, meetingId, items.flatMap(i=>i.clues??[]));
  return items;
}

interface BindingOptions {
  attendanceOnly?: boolean;
  learnAlias?: boolean;
  sourceVersion?: string;
  /** 确认时这个称呼对应的单位；不传则用人物档案上的单位 */
  unit?: string;
}

/** 同一称呼 + 同一单位只保留一条，重复确认只更新时间 */
async function recordCallSign(db: Db, personId: string, rawLabel: string, unit: string | null, role: string | null, meetingId: string): Promise<void> {
  const label = normalizeName(rawLabel);
  if (!callSignKeyOf(label)) return;
  await db.query(
    `UPDATE mn_people p
        SET metadata = COALESCE(p.metadata, '{}'::jsonb) || jsonb_build_object('callSigns', (
              SELECT COALESCE(jsonb_agg(e), '[]'::jsonb) FROM (
                SELECT e FROM jsonb_array_elements(COALESCE(p.metadata->'callSigns', '[]'::jsonb)) e
                 WHERE NOT (e->>'label' = $2 AND COALESCE(e->>'unit', '') = COALESCE($3::text, ''))
                UNION ALL
                SELECT jsonb_build_object('label', $2, 'unit', $3::text, 'role', $4::text, 'meetingId', $5::text, 'at', NOW()::text)
              ) x(e)))
      WHERE p.id = $1::uuid`,
    [personId, label, unit ?? null, role ?? null, meetingId],
  );
}

export async function confirmMeetingParticipantBinding(
  deps: ParticipantDeps,
  meetingId: string,
  participantId: string,
  targetPersonId: string,
  workspaceId: string | null = null,
  options: BindingOptions = {},
): Promise<ConfirmParticipantBindingResult> {
  if (deps.db.withWorkspace) {
    const owner = workspaceId ?? (await deps.db.query('SELECT workspace_id FROM assets WHERE id = $1', [meetingId])).rows[0]?.workspace_id;
    if (!owner) throw Object.assign(new Error('会议不存在'), { code: 'PARTICIPANT_OR_PERSON_NOT_FOUND' });
    return deps.db.withWorkspace(owner, tx => confirmInWorkspace({ ...deps, db: tx }, meetingId, participantId, targetPersonId, owner, options));
  }
  return confirmInWorkspace(deps, meetingId, participantId, targetPersonId, workspaceId, options);
}

async function confirmInWorkspace(deps: ParticipantDeps, meetingId: string, participantId: string,
  targetPersonId: string, workspaceId: string | null, options: BindingOptions): Promise<ConfirmParticipantBindingResult> {
  const current = await deps.db.query(
    `SELECT mp.id::text AS id, mp.raw_label, mp.normalized_label, mp.status,
            (mp.metadata ? 'observedHash') AS source_observation,
            mp.metadata->'identityEvidence' AS prior_evidence, a.content,
            COALESCE(substring(a.title from '^([0-9]{4}-[0-9]{2}-[0-9]{2})'),
              left(a.metadata->>'meeting_date',10), left(a.metadata->>'occurred_at',10)) AS meeting_date, a.workspace_id::text AS meeting_workspace, p.id::text AS person_id, p.canonical_name, p.workspace_id::text AS workspace_id,
            p.metadata->>'person_kind' AS person_kind, p.org AS person_org, p.role AS person_role
       FROM mn_meeting_participants mp
       JOIN assets a ON a.id = mp.meeting_id AND ($4::uuid IS NULL OR a.workspace_id = $4::uuid)
       CROSS JOIN LATERAL (
         SELECT id, canonical_name, workspace_id, metadata, org, role
           FROM mn_people WHERE id = $2::uuid
       ) p
      WHERE mp.id = $1::uuid AND mp.meeting_id = $3 FOR UPDATE OF a, mp`,
    [participantId, targetPersonId, meetingId, workspaceId],
  );
  if (!current.rows.length) {
    throw Object.assign(new Error('participant or target person not found'), { code: 'PARTICIPANT_OR_PERSON_NOT_FOUND' });
  }
  const row = current.rows[0] as any;
  const meetingWorkspaceId = row.meeting_workspace;
  if (!meetingWorkspaceId || row.workspace_id !== meetingWorkspaceId) {
    throw Object.assign(new Error('target person is not in meeting workspace'), { code: 'PERSON_NOT_IN_MEETING_WORKSPACE' });
  }
  if (row.person_kind && row.person_kind !== 'person') {
    throw Object.assign(new Error('target person kind is invalid'), { code: 'INVALID_TARGET_PERSON_KIND' });
  }

  const source = readIdentitySource(row.content ?? '');
  if (options.sourceVersion && source.hash !== options.sourceVersion) {
    throw Object.assign(new Error('会议原文已更新，请刷新后重新核对'), { code: 'SOURCE_CHANGED' });
  }
  if (options.attendanceOnly) {
    if (row.status !== 'pending') throw Object.assign(new Error('该标签已处理，请刷新'), { code: 'PARTICIPANT_CHANGED' });
    const id = await confirmAttendance(deps.db, meetingWorkspaceId, meetingId, participantId, row.raw_label,
      { id: targetPersonId, name: row.canonical_name }, source, row.meeting_date);
    return { participantId: id, meetingId, target: { id: targetPersonId, canonicalName: row.canonical_name },
      reassigned: [], affectedTensionCount: 0 };
  }
  const prior = row.prior_evidence;
  const keepAlias = prior?.personId === targetPersonId && prior.sourceHash === source.hash &&
    prior.facts?.some((f: {field: string}) => f.field === '人工确认花名');
  const evidence = captureBindingEvidence(source, row.raw_label, row.canonical_name, targetPersonId, options.learnAlias ?? keepAlias);
  const written = await deps.db.query(
    `UPDATE mn_meeting_participants mp
        SET confirmed_person_id = $2::uuid,
            metadata = COALESCE(mp.metadata, '{}'::jsonb) || jsonb_build_object('identityEvidence', $3::jsonb),
            status = 'confirmed',
            confirmed_at = NOW(),
            updated_at = NOW()
       FROM assets a WHERE mp.id = $1::uuid AND a.id = mp.meeting_id AND a.workspace_id = $4::uuid
         AND COALESCE(a.content,'') = $5 AND mp.raw_label = $6 RETURNING mp.id`,
    [participantId, targetPersonId, JSON.stringify(evidence), meetingWorkspaceId, row.content ?? '', row.raw_label],
  );
  if (!written.rows.length) throw Object.assign(new Error('会议原文或标签已更新，请重新核对'), { code: 'SOURCE_CHANGED' });
  // 确认的是称呼（胡总 / 一帆总）时，把「称呼 + 当时的单位 + 职务」记到人物上，供后续会议匹配复用
  if (!options.attendanceOnly) await recordCallSign(deps.db, targetPersonId, row.raw_label, options.unit ?? row.person_org ?? null, row.person_role ?? null, meetingId);
  await syncParticipantOverride(
    deps.db,
    meetingId,
    String(row.raw_label),
    targetPersonId,
    String(row.canonical_name),
    meetingWorkspaceId,
    row.source_observation === true,
  );

  const unresolvedIds = await resolveMatchingUnresolvedIds(deps.db, meetingId, String(row.normalized_label));
  await markUnresolvedResolved(deps.db, unresolvedIds);

  const srcPersonId = await findSourcePersonId(
    deps.db,
    meetingId,
    String(row.raw_label),
    String(row.normalized_label),
    targetPersonId,
  );
  const reassigned = srcPersonId && isUuid(meetingId)
    ? await reassignMeetingPerson(deps.db, meetingId, srcPersonId, targetPersonId)
    : [];
  const tensionHit = reassigned.find((x) => x.table === 'mn_tensions');

  return {
    participantId,
    meetingId,
    target: {
      id: String(row.person_id),
      canonicalName: String(row.canonical_name),
    },
    reassigned,
    affectedTensionCount: tensionHit?.reassigned ?? 0,
  };
}
