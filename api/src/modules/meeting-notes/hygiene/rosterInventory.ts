import type { DatabaseAdapter } from '../types.js';
import { legacyNormalizeName } from '../parse/participantExtractor.js';
import { backfillResolvedPerson, unlinkedPersonNames } from '../runs/staged/personBackfill.js';
import { affectedReferences } from '../runs/staged/attendanceWorker.js';
import { planRoster, visibleLabel, type RosterMeeting, type RosterProof, type RosterProposal } from './rosterPlan.js';

const rule = 'daily-roster-v1';
type Source = RosterMeeting & { analysis?: Record<string, unknown> };

export interface InventoryCounts {
  created: number;
  confirmed: number;
  resolved: number;
  backfilled: number;
  review: number;
}

// Only completed, visible meeting sources are evidence. Do not import another tenant's
// confirmations, even when that tenant has a copy of the same recording.
async function loadRoster(db: DatabaseAdapter, ws: string, lock: boolean) {
  const meetings = await db.query(
    `SELECT a.id, a.content, s.canonical_meeting_id AS "canonicalId", a.metadata->'participantOverrides' AS overrides,
        a.metadata#>'{attendanceReview,reasons}' AS "attendanceReasons",
        ${lock ? "a.metadata->'analysis'" : 'NULL'} AS analysis,
        CASE WHEN jsonb_typeof(a.metadata->'participants')='array' THEN a.metadata->'participants'
             WHEN jsonb_typeof(a.metadata#>'{analysis,participants}')='array' THEN a.metadata#>'{analysis,participants}'
             ELSE '[]'::jsonb END AS visible,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('raw',p.raw_label,'status',p.status,
          'personId',p.confirmed_person_id,'observedHash',coalesce(p.metadata#>>'{identityEvidence,sourceHash}',p.metadata->>'observedHash')))
          FROM mn_meeting_participants p WHERE p.meeting_id=a.id), '[]') AS participants,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('raw',u.raw_name,'status',u.status,
          'personId',u.resolved_person_id,'rejected',u.metadata->'rejected_ids'))
          FROM mn_unresolved_mentions u WHERE u.workspace_id=a.workspace_id AND u.meeting_id::text=a.id), '[]') AS mentions
       FROM assets a LEFT JOIN mn_meeting_same_as s ON s.workspace_id=a.workspace_id AND s.meeting_id::text=a.id
      WHERE a.workspace_id=$1::uuid AND a.type='meeting_minutes' AND NOT a.is_deleted AND NOT a.is_hidden
        AND a.id ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
        AND a.metadata#>>'{analysis,_generated,by}'='staged' AND a.content IS NOT NULL
        AND a.metadata#>>'{analysis,manualOverride}' IS DISTINCT FROM 'true'
        AND NOT EXISTS (SELECT 1 FROM mn_runs r WHERE r.workspace_id=a.workspace_id
          AND r.scope_id::text=a.id AND r.state IN ('running','queued'))
      ORDER BY a.created_at, a.id ${lock ? 'FOR UPDATE OF a' : ''}`,
    [ws],
  );
  const people = await db.query(
    `SELECT id,canonical_name AS "canonicalName",aliases,org,
       CASE WHEN metadata->>'is_person'='false' THEN 'excluded' ELSE metadata->>'person_kind' END AS "personKind"
       FROM mn_people WHERE workspace_id=$1::uuid ORDER BY id ${lock ? 'FOR SHARE' : ''}`,
    [ws],
  );
  const ignored = await db.query('SELECT normalized_name FROM mn_name_ignore WHERE workspace_id=$1::uuid', [ws]);
  const sources = meetings.rows as Source[];
  const byId = new Map(sources.map((s) => [s.id, s]));
  for (const ref of await unlinkedPersonNames(db, ws)) {
    const source = byId.get(ref.meeting_id);
    if (source) (source.references ??= []).push(ref.raw_name);
  }
  const proposals = planRoster(
    sources,
    people.rows,
    ignored.rows.map((r) => r.normalized_name),
  );
  return { proposals, sources: byId };
}

/** Inspect the decision list without enabling the job, locking documents or writing data. */
export async function previewRoster(db: DatabaseAdapter, ws: string) {
  return (await loadRoster(db, ws, false)).proposals;
}

async function createPerson(db: DatabaseAdapter, ws: string, p: RosterProposal) {
  // No remote embeddings, fuzzy minting, public aliases or meeting text outside this transaction.
  const { EntityResolver } = await import('../../content-library/index.js');
  const resolver = new EntityResolver(db, { embed: async () => [], embedBatch: async () => [] });
  const existing = await resolver.findByNameOrAlias(p.name, ws);
  const entity =
    existing && (existing.canonicalName !== p.name || existing.entityType !== 'person')
      ? null
      : await resolver.resolveAndRegister(
          { canonicalName: p.name, aliases: [], entityType: 'person', metadata: {} },
          { workspaceId: ws },
        );
  const metadata = {
    person_kind: 'person',
    created_by: rule,
    rosterReview: {
      reason: p.reason,
      meetings: p.meetings,
      evidence: p.evidence.map((e) => ({ meetingId: e.meetingId, sourceHash: e.hash, lines: e.lines })),
    },
  };
  const result = await db.query(
    `INSERT INTO mn_people(workspace_id,canonical_name,first_seen_meeting_id,metadata,content_entity_id)
     SELECT a.workspace_id,$2::text,a.id::uuid,$4::jsonb,$5::uuid FROM assets a
      WHERE a.workspace_id=$1::uuid AND a.id=$3 AND NOT EXISTS (
        SELECT 1 FROM mn_people x WHERE x.workspace_id=$1::uuid AND (x.canonical_name=$2 OR $2=ANY(x.aliases)))
     RETURNING id`,
    [ws, p.name, p.evidence[0].meetingId, JSON.stringify(metadata), entity?.id ?? null],
  );
  if (!result.rows[0]) throw new Error('花名册已变化，稍后重新盘点');
  return String(result.rows[0].id);
}

async function confirmSpeaker(
  db: DatabaseAdapter,
  ws: string,
  source: Source,
  e: RosterProof,
  name: string,
  personId: string,
  reason: string,
) {
  const key = legacyNormalizeName(e.raw);
  if (e.locked) return false;
  const metadata = {
    rosterAuto: { rule, reason },
    identityEvidence: { sourceHash: e.hash, personId, lines: e.lines, facts: [] },
  };
  const saved = await db.query(
    `INSERT INTO mn_meeting_participants AS p
       (meeting_id,raw_label,normalized_label,label_kind,status,confirmed_person_id,confirmed_at,metadata)
       SELECT a.id,$3,$4,'named','confirmed',$5::uuid,now(),$6::jsonb FROM assets a
        JOIN mn_people x ON x.workspace_id=a.workspace_id AND x.id=$5::uuid
        WHERE a.workspace_id=$1::uuid AND a.id=$2 AND sha256(convert_to(a.content,'UTF8'))=decode($7,'hex')
     ON CONFLICT (meeting_id,normalized_label) DO UPDATE
        SET status='confirmed',confirmed_person_id=EXCLUDED.confirmed_person_id,confirmed_at=now(),
            metadata=p.metadata||EXCLUDED.metadata,updated_at=now()
      WHERE p.status='pending' AND p.confirmed_person_id IS NULL AND p.raw_label=EXCLUDED.raw_label
      RETURNING id`,
    [ws, e.meetingId, e.raw, key, personId, JSON.stringify(metadata), e.hash],
  );
  if (!saved.rows.length) throw new Error('参会人或原文已变化，稍后重新盘点');

  const visible = source.visible ?? [];
  const linked = { id: personId, confirmedPersonId: personId, name, rawLabel: e.raw };
  const prev = visible.findIndex((v) => legacyNormalizeName(visibleLabel(v)) === key);
  if (prev >= 0) {
    const prior = visible[prev];
    const updated = { ...(typeof prior === 'object' ? prior : {}), ...linked };
    if (
      prior &&
      typeof prior === 'object' &&
      prior.id &&
      prior.id !== personId &&
      affectedReferences(source.analysis, [{ id: prior.id, name: '' }], []).length
    )
      updated.id = prior.id;
    if (updated.role === '仅本场，身份待核') delete updated.role;
    visible[prev] = updated;
  } else if (!visible.some((v) => typeof v === 'object' && v?.id === personId)) visible.push(linked);
  source.visible = visible;
  return true;
}

async function queueReview(db: DatabaseAdapter, ws: string, p: RosterProposal) {
  for (const e of p.evidence) {
    if (e.locked) continue;
    const info = { rule, reason: p.reason, meetings: p.meetings, lines: e.lines, sourceHash: e.hash };
    await db.query(
      `INSERT INTO mn_unresolved_mentions AS u(workspace_id,meeting_id,raw_name,normalized_name,match_tier,metadata)
       VALUES($1,$2,$3,$4,'none',jsonb_build_object('rosterReview',$5::jsonb))
       ON CONFLICT (meeting_id,normalized_name) DO UPDATE SET metadata=u.metadata||EXCLUDED.metadata
        WHERE u.workspace_id=$1 AND u.status='pending' AND u.resolved_person_id IS NULL
          AND u.metadata->'rosterReview' IS DISTINCT FROM $5::jsonb`,
      [ws, e.meetingId, e.raw, p.name, JSON.stringify(info)],
    );
  }
}

async function applyPlan(db: DatabaseAdapter, ws: string) {
  const { proposals, sources } = await loadRoster(db, ws, true);
  const counts: InventoryCounts = { created: 0, confirmed: 0, resolved: 0, backfilled: 0, review: 0 };
  const changed = new Set<string>();
  const review = new Set<string>();
  for (const p of proposals) {
    if (p.action === 'review') {
      await queueReview(db, ws, p);
      review.add(p.name);
      continue;
    }
    const id = p.personId ?? (await createPerson(db, ws, p));
    if (!p.personId) counts.created++;
    const names = new Map<string, Set<string>>();
    for (const e of [...p.evidence, ...p.mentions]) {
      if (!names.has(e.meetingId)) names.set(e.meetingId, new Set([p.name]));
      names.get(e.meetingId)!.add(e.raw);
    }
    for (const e of p.evidence) {
      if (await confirmSpeaker(db, ws, sources.get(e.meetingId)!, e, p.canonicalName ?? p.name, id, p.reason)) {
        counts.confirmed++;
        changed.add(e.meetingId);
      }
    }
    for (const [meetingId, labels] of names) {
      const resolved = await db.query(
        `UPDATE mn_unresolved_mentions SET status='resolved',resolution=$5,resolved_person_id=$3,
             resolved_at=now(),metadata=metadata||jsonb_build_object('rosterAuto',$6::text)
          WHERE workspace_id=$1::uuid AND meeting_id=$2::uuid AND status='pending'
            AND resolved_person_id IS NULL AND raw_name=ANY($4::text[])
            AND coalesce(metadata->'rejected_ids','[]'::jsonb)='[]'::jsonb RETURNING id`,
        [ws, meetingId, id, [...labels], p.personId ? 'bound' : 'created', rule],
      );
      counts.resolved += resolved.rows.length;
      counts.backfilled += await backfillResolvedPerson(db, {
        workspaceId: ws,
        meetingId,
        names: [...labels],
        personId: id,
        activeStagedOnly: true,
      });
    }
  }
  for (const id of changed) {
    await db.query(
      `UPDATE assets SET metadata=jsonb_set(metadata,'{participants}',$3::jsonb),updated_at=now()
      WHERE workspace_id=$1 AND id=$2`,
      [ws, id, JSON.stringify(sources.get(id)!.visible)],
    );
  }
  return { ...counts, review: review.size };
}

/** The production adapter supplies a workspace transaction. Never write via a bare pool. */
export async function runRosterInventory(db: DatabaseAdapter, ws: string) {
  if (!db.withWorkspace) return;
  return db.withWorkspace(ws, async (tx) => {
    const enabled = await tx.query(
      `SELECT 1 FROM workspaces WHERE id=$1 AND NOT is_shared
        AND settings->'meetingRosterAuto'='true'::jsonb FOR SHARE`,
      [ws],
    );
    if (!enabled.rows.length) return;
    const lock = await tx.query(
      "SELECT pg_try_advisory_xact_lock(hashtext('mn_roster_daily'),hashtext($1)) AS acquired",
      [ws],
    );
    if (!lock.rows[0]?.acquired) return;
    return applyPlan(tx, ws);
  });
}
