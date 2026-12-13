import { createHash } from 'node:crypto';
import type { DatabaseAdapter } from '../../types.js';
import { audit, promote, sibling, type Person } from './attendance.js';
import { buildStage0 } from './stage0.js';

export const ruleVersion = 'attendance-1';
const state = `(SELECT coalesce(jsonb_agg(jsonb_build_object('raw_label',mp.raw_label,'status',mp.status,'id',mp.confirmed_person_id,'name',p.canonical_name) ORDER BY mp.id),'[]')
 FROM mn_meeting_participants mp LEFT JOIN mn_people p ON p.id=mp.confirmed_person_id
 WHERE mp.meeting_id=a.id AND mp.status IN ('confirmed','rejected'))`;
const peers = `(SELECT coalesce(jsonb_agg(jsonb_build_object('id',b.id,'source',b.content) ORDER BY b.id),'[]')
 FROM mn_meeting_same_as s JOIN assets b ON b.workspace_id=s.workspace_id AND b.id=CASE WHEN s.meeting_id=a.id THEN s.canonical_meeting_id ELSE s.meeting_id END
 WHERE s.workspace_id=a.workspace_id AND a.id IN(s.meeting_id,s.canonical_meeting_id) AND b.id<>a.id AND b.content IS NOT NULL
 AND s.reason IN ('duplicate','contained','same_recording'))`;
const version = `md5(jsonb_build_array(a.content,a.metadata->'analysis',a.metadata->'participants',a.metadata->'participantOverrides',${state},${peers})::text)`;
export function reviewedNames(meta: any, sourceHash?: string): Person[] {
  const p = Array.isArray(meta?.participants) ? meta.participants.filter((x: any) => x?.id && x.name) : [];
  const origin = meta?.analysis?.attendanceSourceHash ?? meta?.rosterReview20261213?.sourceHash ?? meta?.attendanceReview?.sourceHash;
  if (origin && sourceHash && origin !== sourceHash) return [];
  const base = meta?.analysis?.participants;
  if (meta?.rosterReview20261213 || !Array.isArray(base)) return p;
  const local = new Set(
    (meta?.analysis?.attendanceReceipts ?? [])
      .filter((x: any) => x.reason === 'preserved')
      .map((x: any) => x.name),
  );
  return p.filter(
    (x: Person) =>
      String(x.id).startsWith('local:') ||
      local.has(x.name) ||
      !base.some((y: Person) => y.id === x.id && y.name === x.name && y.role === x.role),
  );
}
export async function repairAttendance(db: DatabaseAdapter, workspace: string, execute = false) {
  const result = { checked: 0, written: 0, stale: 0, unchanged: 0, pending: 0 };
  const rows = await db.query(
    `SELECT a.id,a.content,a.metadata,${state} reviews,${peers} peers,${version} version
 FROM assets a WHERE a.workspace_id=$1 AND a.metadata#>>'{analysis,_generated,by}'='staged'
 AND (a.metadata#>>'{analysis,manualOverride}') IS DISTINCT FROM 'true' AND a.content IS NOT NULL
 AND a.metadata#>>'{attendanceReview,version}' IS DISTINCT FROM $2||${version} ORDER BY a.id LIMIT 50`,
    [workspace, ruleVersion],
  );
  for (const row of rows.rows) {
    const { content: source, metadata: meta, id, reviews } = row;
    if (!id || !source || !Array.isArray(reviews)) continue;
    result.checked++;
    const previous = Array.isArray(meta.participants) ? meta.participants : (meta.analysis?.participants ?? []);
    if (
      !Array.isArray(previous) ||
      previous.some((p: any) => typeof p?.name !== 'string' || typeof p.id !== 'string')
    ) {
      result.pending++;
      if (execute)
        await db.query(
          `UPDATE assets a SET metadata=metadata||$3::jsonb WHERE workspace_id=$1 AND id=$2 AND ${version}=$4`,
          [
            workspace,
            id,
            JSON.stringify({
              attendanceReview: { version: ruleVersion + row.version, reasons: ['invalid_roster'] },
            }),
            row.version,
          ],
        );
      continue;
    }
    const speakers = buildStage0({ content: source }).speakers;
    const related = row.peers.flatMap((p: any) =>
      sibling({ workspace, event: id, source }, { ...p, event: id, workspace }),
    );
    const plan = promote({
      source,
      meetingId: id,
      speakers,
      previous,
      protected: true,
      peers: related,
      confirmed: reviews.filter((r) => r.status === 'confirmed' && r.name),
      rejected: reviews.filter((r) => r.status === 'rejected').map((r) => r.raw_label),
    });
    const reasons = audit(source, plan.people, speakers);
    // Never detach references automatically. A non-additive change requires a separate review.
    const conflict =
      previous.some((p: Person) => !plan.people.some((x) => x.id === p.id && x.name === p.name)) ||
      plan.receipts.some((x) => x.reason === 'alias_conflict');
    if (conflict)
      reasons.push(
        'check_references',
        ...affectedReferences(meta.analysis, previous, plan.people).map((k) => 'reference:' + k),
      );
    const apply = !conflict && plan.people.length > previous.length;
    if (reasons.length) result.pending++;
    if (!apply) result.unchanged++;
    if (!execute) continue;
    const review = {
      sourceHash: createHash('sha256').update(source).digest('hex'),
      version: ruleVersion + row.version,
      reasons,
      receipts: plan.receipts,
    };
    const patch = apply ? { participants: plan.people, attendanceReview: review } : { attendanceReview: review };
    const saved = await db.query(
      `UPDATE assets a SET metadata=jsonb_set(metadata||$3::jsonb,'{attendanceReview,version}',
     to_jsonb($5::text||${version.replace("a.metadata->'participants'", "coalesce($3::jsonb->'participants',a.metadata->'participants')")})),updated_at=now()
   WHERE a.workspace_id=$1 AND a.id=$2 AND ${version}=$4 RETURNING metadata->'participants' people`,
      [workspace, id, JSON.stringify(patch), row.version, ruleVersion],
    );
    if (!saved.rows.length) result.stale++;
    else if (apply) {
      const actual = saved.rows[0].people;
      if (
        actual?.length !== plan.people.length ||
        plan.people.some((p, i) => actual[i].id !== p.id || actual[i].name !== p.name)
      )
        throw Error('attendance readback mismatch');
      result.written++;
    }
  }
  return result;
}

// Check the references in the stored detail view before accepting a non-additive change.
export function affectedReferences(analysis: any, previous: Person[], next: Person[]) {
  const removed = new Set(
    previous
      .filter((p) => !next.some((q) => q.id === p.id && q.name === p.name))
      .flatMap((p) => [p.name, p.id, p.rawLabel].filter(Boolean)),
  );
  const affected = (value: unknown): boolean =>
    typeof value === 'string'
      ? removed.has(value)
      : !!value && typeof value === 'object' && Object.values(value).some(affected);
  const fields = {
    tension: analysis?.tension,
    newCognition: analysis?.newCognition,
    actionItems: analysis?.summary?.actionItems,
    consensus: analysis?.consensus,
    focusMap: analysis?.focusMap,
  };
  return removed.size
    ? Object.entries(fields)
        .filter(([, value]) => affected(value))
        .map(([k]) => k)
    : [];
}
