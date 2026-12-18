import type { DatabaseAdapter } from '../types.js';
import { memoryLineHints } from '../../content-library/index.js';
import { visibleAsset } from '../scope/visibility.js';
import { buildStage0 } from '../runs/staged/stage0.js';
import { projectMemory, type Frame } from './projection.js';

const time = (v: unknown) => (v instanceof Date ? v.getTime() : v ? new Date(String(v)).getTime() : Infinity);
const allowed = (date: unknown, cutoff: number) => Number.isFinite(time(date)) && time(date) <= cutoff;

// One visible snapshot. Keep verdicts separate from retrieval inputs. No current ledger state in the predictor.
export async function readFrames(
  db: DatabaseAdapter,
  ws: string,
  target: string | null,
  scope: string | null = null,
) {
  const meetings = await db.query(
    `WITH target AS (
 SELECT m.meeting_date at FROM v_mn_meeting m JOIN assets a ON a.workspace_id=$1 AND a.id=m.id AND ${visibleAsset('a')}
 WHERE m.workspace_id=$1 AND m.id=$2)
 SELECT m.id,m.meeting_date,a.created_at,a.updated_at,a.content,
 copy.canonical_meeting_id,copy.detected_at,
 (SELECT jsonb_agg(jsonb_build_array(s.id,b.bound_at) ORDER BY s.id) FROM mn_scope_members b
 JOIN mn_scopes s ON s.workspace_id=$1 AND s.id=b.scope_id AND s.kind='project' AND s.status='active'
 WHERE b.workspace_id=$1 AND b.meeting_id::text=m.id) AS projects,
 (SELECT jsonb_agg(jsonb_build_array(p.id,b.confirmed_at)) FROM mn_meeting_participants b
 JOIN mn_people p ON p.id=b.confirmed_person_id AND p.workspace_id=$1 WHERE b.meeting_id=m.id AND b.status='confirmed') AS people
 FROM v_mn_meeting m JOIN assets a ON a.workspace_id=$1 AND a.id=m.id AND ${visibleAsset('a')}
 LEFT JOIN mn_meeting_same_as copy ON copy.workspace_id=$1 AND copy.meeting_id=m.id
 WHERE m.workspace_id=$1 AND m.meeting_date IS NOT NULL AND ($2::text IS NULL OR m.id=$2 OR
 (m.meeting_date<(SELECT at FROM target) AND m.meeting_date>=(SELECT at FROM target)-interval '180 days'))
 AND ($3::uuid IS NULL OR EXISTS(SELECT FROM mn_scope_members b JOIN mn_scopes s ON s.workspace_id=$1 AND s.id=b.scope_id
 WHERE b.workspace_id=$1 AND b.scope_id=$3 AND b.meeting_id::text=m.id AND s.status='active'))
 ORDER BY m.meeting_date DESC,m.id LIMIT $4`,
    [ws, target, scope, target ? 121 : 501],
  );
  const truncated = meetings.rows.length > (target ? 120 : 500);
  const visible = meetings.rows.slice(0, target ? 120 : 500);
  if (target && !visible.some((r) => r.id === target)) return;
  const ids = visible.map((r) => r.id);
  const actions = await db.query(
    `SELECT c.id,c.meeting_id::text AS mid,c.source,c.text,c.person_id,c.anchor_turns,c.evidence_refs,c.updated_at,c.state,
 d.title,d.observed
 FROM mn_commitments c LEFT JOIN LATERAL(
 SELECT min(x.title) AS title,max(greatest(x.updated_at,r.updated_at)) AS observed FROM mn_relations r
 JOIN mn_decisions x ON x.workspace_id=$1 AND x.id=r.dst_id AND x.meeting_id=c.meeting_id
 AND x.confidentiality IN ('public','internal') AND x.node_status='active' AND x.retracted_at IS NULL
 WHERE r.workspace_id=$1 AND r.src_type='mn.commitment' AND r.src_id=c.id AND r.rel='implements'
 AND r.status='active' AND r.dst_type='mn.decision' HAVING count(DISTINCT x.id)=1) d ON true
 WHERE c.workspace_id=$1 AND c.node_status='active' AND c.retracted_at IS NULL AND c.confidentiality IN ('public','internal')
 AND c.meeting_id::text=ANY($2::text[]) ORDER BY c.id`,
    [ws, ids],
  );
  const lines = await memoryLineHints(db, ws, actions.rows, scope);
  const relations = await db.query(
    `SELECT r.src_id::text AS mid,r.dst_id,r.rel,r.status,r.created_by,r.evidence,r.updated_at,r.src_type
 FROM mn_relations r WHERE r.workspace_id=$1 AND r.meeting_id::text=ANY($2::text[]) AND
 ((r.src_type='mn.meeting' AND r.src_id=r.meeting_id AND r.dst_type='mn.commitment'
 AND r.rel IN ('progresses','completes','cancels')) OR
 (r.rel='about' AND r.status='active' AND r.dst_type='content.entity' AND r.src_type='mn.commitment'))
 ORDER BY r.id`,
    [ws, ids],
  );
  const turns = new Map(visible.map((m) => [m.id, buildStage0({ content: m.content ?? '' }).turns]));
  const byMeeting = new Map<string, any[]>(),
    bySource = new Map<string, any[]>();
  for (const [rows, key, map] of [
    [actions.rows, 'mid', byMeeting],
    [relations.rows, 'mid', bySource],
  ] as const)
    for (const row of rows) {
      const group = map.get(row[key]) ?? [];
      group.push(row);
      map.set(row[key], group);
    }
  // For an ingestion-time audit, omit later edits entirely. Never backdate a current snapshot.
  function snapshot(cutoff = Infinity): Frame[] {
    return visible
      .filter((r) => allowed(r.updated_at, cutoff))
      .map((m) => {
        const links = (rows: [string, string][] | null) =>
          (rows ?? []).filter(([, date]) => allowed(date, cutoff)).map(([id]) => id);
        const actions = (byMeeting.get(m.id) ?? [])
          .filter((r) => allowed(r.updated_at, cutoff))
          .map((c) => {
            const line = lines.get(c.id);
            return {
              id: c.id,
              source: c.source,
              text: c.text,
              known: time(c.updated_at),
              owner: c.person_id,
              anchors: c.anchor_turns,
              refs: c.evidence_refs,
              decision: allowed(c.observed, cutoff) ? c.title : undefined,
              line: line && line.known <= cutoff ? line.key : undefined,
              entities: (bySource.get(c.id) ?? [])
                .filter((r) => r.rel === 'about' && allowed(r.updated_at, cutoff))
                .map((r) => r.dst_id),
            };
          });
        return {
          id: m.id,
          ws,
          at: time(m.meeting_date),
          known: time(m.created_at),
          group: allowed(m.detected_at, cutoff) ? m.canonical_meeting_id : m.id,
          turns: turns.get(m.id)!,
          projects: links(m.projects),
          people: links(m.people),
          actions,
          entities: actions.flatMap((a) => a.entities),
          events: (bySource.get(m.id) ?? [])
            .filter((r) => r.src_type === 'mn.meeting' && allowed(r.updated_at, cutoff))
            .map((r) => ({
              id: r.dst_id,
              known: time(r.updated_at),
              rel: r.rel,
              status: r.status,
              human: r.created_by === 'human',
              turn: r.evidence?.[0]?.turn,
              quote: r.evidence?.[0]?.quote,
            })),
        };
      });
  }
  return {
    snapshot,
    truncated,
    closed: new Set(
      actions.rows.filter((x) => ['done', 'cancelled', 'canceled'].includes(x.state)).map((x) => x.id),
    ),
  };
}

export async function meetingMemory(
  db: DatabaseAdapter,
  ws: string,
  id: string,
  scope: string | null = null,
) {
  const input = await readFrames(db, ws, id, scope);
  if (!input) return;
  const frames = input.snapshot(),
    now = frames.find((x) => x.id === id);
  if (!now) return;
  const result = projectMemory({ ...now, known: Infinity }, frames);
  return {
    meetingId: id,
    more: result.more || input.truncated,
    items: result.items.map((item) => ({
      ...item,
      closed: input.closed.has(item.id),
      baseline: now.events.filter((e) => e.id === item.id).map((e) => ({ rel: e.rel, status: e.status })),
    })),
  };
}
