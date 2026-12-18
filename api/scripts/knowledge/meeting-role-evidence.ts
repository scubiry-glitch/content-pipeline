import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import {
  roleEvidence,
  type Roster,
  type RoleInput,
} from '../../src/modules/meeting-notes/scope/roleEvidence.js';
import { readFirstRun } from './meeting-first-run.js';
import { freezeStack, type Proposal } from './meeting-stack.js';
import type { EvidenceClock } from './meeting-arrival.js';

const visible = `a.workspace_id=$1 AND a.id=ANY($2::text[]) AND a.is_deleted IS NOT TRUE
 AND a.is_hidden IS NOT TRUE AND a.confidentiality IN ('public','internal')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true'`;
const utc = (field: string) => `to_char(${field} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export async function readEvidenceClock(
  db: SuggestDb,
  ws: string,
  ids: string[],
  withMembers = false,
): Promise<EvidenceClock> {
  const finished = await readFirstRun(db, ws, ids);
  const namesAt = new Map<string, string>();
  if (!ws || !ids.length) return { finished, namesAt, agendas: [] };
  // attempted_at reserves budget before inference. Only one complete, dated batch can count.
  const names = await db.query(
    `SELECT a.id,x.names->0->>'recordedAt' AS at
 FROM mn_scope_extractions x JOIN assets a ON a.workspace_id=$1 AND a.id=x.meeting_id::text
 JOIN v_mn_meeting v ON v.workspace_id=$1 AND v.id=a.id
 WHERE x.workspace_id=$1 AND ${visible} AND x.fingerprint=md5(concat_ws(chr(10),v.title,left(a.content,1600)))
 AND x.names->0->>'recordedAt'>=${utc('x.attempted_at')}
 AND NOT EXISTS(SELECT FROM jsonb_array_elements(x.names) n
 WHERE n->>'recordedAt' IS DISTINCT FROM x.names->0->>'recordedAt')`,
    [ws, ids],
  );
  for (const row of names.rows)
    if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(row.at)) namesAt.set(row.id, row.at);
  // Preserve the original row count and ordering for all title comparisons.
  const members = withMembers
    ? `g.workspace_id::text AS workspace,
    ARRAY(SELECT 'mn.'||m.node_type||':'||m.node_id::text FROM mn_agenda_members m
      WHERE m.agenda_item_id=g.id AND g.source='staged' AND m.node_type IN ('decision','commitment')) AS members,`
    : '';
  const { rows } = await db.query(
    `SELECT a.id AS meeting,g.title,${members}g.run_id::text AS "runId",${utc('g.created_at')} AS at
 FROM mn_agenda_items g JOIN assets a ON a.id=g.meeting_id::text AND a.workspace_id=$1
 WHERE g.workspace_id=$1 AND ${visible} ORDER BY a.id,g.title,g.id`,
    [ws, ids],
  );
  return { finished, namesAt, agendas: rows };
}

const joins = `FROM mn_meeting_participants b JOIN assets a ON a.workspace_id=$1 AND a.id=b.meeting_id
 JOIN mn_people p ON p.id=b.confirmed_person_id AND p.workspace_id=$1
 WHERE ${visible} AND b.status='confirmed' AND p.metadata->>'is_person' IS DISTINCT FROM 'false'
 AND coalesce(p.metadata->>'person_kind','person')='person'`;

export async function readAttendance(db: SuggestDb, ws: string, ids: string[]) {
  if (!ws || !ids.length) return [];
  const { rows } = await db.query(
    `SELECT DISTINCT a.workspace_id::text AS workspace,a.id AS "meetingId",p.id::text AS "personId",b.status ${joins}`,
    [ws, ids],
  );
  return rows;
}

export async function readRoster(db: SuggestDb, ws: string, ids: string[]): Promise<Roster> {
  if (!ws || !ids.length) return { people: [], bindings: [] };
  const people = await db.query(
    `SELECT DISTINCT p.workspace_id::text AS workspace,p.id::text AS id,
 ${utc('p.updated_at')} AS at,p.metadata->'nameRepairProfile' AS history ${joins} ORDER BY id`,
    [ws, ids],
  );
  const bindings = await db.query(
    `SELECT a.workspace_id::text AS workspace,a.id AS "meetingId",b.id::text AS id,
 b.raw_label AS label,p.id::text AS "personId",b.status,b.metadata->'identityEvidence' AS evidence,
 CASE WHEN b.confirmed_at IS NOT NULL AND b.updated_at IS NOT NULL THEN
 ${utc('greatest(b.confirmed_at,b.updated_at)')} END AS at ${joins} ORDER BY a.id,b.id`,
    [ws, ids],
  );
  return { people: people.rows, bindings: bindings.rows };
}

type Cohort = RoleInput & {
  refs: Parameters<typeof freezeStack>[0]['refs'];
  base: Record<'first' | 'back', Proposal[]>;
};
export function roleStudy(input: Cohort) {
  const grade = { ...input, roots: new Set<string>() };
  function pass(first: boolean) {
    const rows = input.base[first ? 'first' : 'back'];
    const result = roleEvidence(input, first);
    const baseline = { name: 'baseline', rows };
    const reference = freezeStack(grade, [baseline], first);
    function compare(name: 'presence' | 'assigned' | 'named') {
      const extra = result[name];
      const { frozen, kept, score } = freezeStack(grade, [baseline, { name, rows: extra }], first);
      return {
        pairs: extra.length,
        vetoed: result.vetoed[name],
        overlap: frozen[1].overlap,
        added: score(frozen[1].gain),
        covered: kept.size,
      };
    }
    return {
      attended: result.attended,
      affiliated: result.affiliated,
      baseline: reference.score(reference.kept),
      presence: compare('presence'),
      assigned: compare('assigned'),
      named: compare('named'),
    };
  }
  return { size: input.docs.length, successful: input.finished.size, first: pass(true), back: pass(false) };
}
