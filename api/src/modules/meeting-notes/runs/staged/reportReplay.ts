import { visibleAsset } from '../../scope/visibility.js';
import type { DatabaseAdapter } from '../../types.js';
import { buildStage0 } from './stage0.js';
import { reportEvidence } from './reportEvidence.js';
import { recallOptionsFromEnv } from './stage2Recall.js';
import type { ReplayTarget } from './stage2Replay.js';

// A later meeting without any previous L2 conclusions can use spare replay
// slots. Only the usual Stage 2 model and gates may decide the actual relation.
export async function appendReportTargets(
  db: DatabaseAdapter,
  args: {
    workspaceId: string;
    meetingId: string;
    meetingDate: string;
    deliveries?: string[];
    limit: number;
  },
  rows: ReplayTarget[],
) {
  if (rows.length >= args.limit || !args.deliveries?.length) return;
  const later = await db.query(
    `WITH meetings AS (
       SELECT m.id,m.meeting_date,ARRAY(SELECT DISTINCT s.id FROM mn_scope_members b
         JOIN mn_scopes s ON s.workspace_id=$1 AND s.id=b.scope_id AND s.kind='project' AND s.status='active'
         WHERE b.workspace_id=$1 AND b.meeting_id::text=m.id ORDER BY s.id) AS projects
       FROM v_mn_meeting m JOIN assets a ON a.workspace_id=$1 AND a.id=m.id AND ${visibleAsset('a')}
       WHERE m.workspace_id=$1 AND (m.id=$2 OR
        (m.meeting_date>$3::timestamptz AND m.meeting_date<=$3::timestamptz+make_interval(days=>$4::int))))
       SELECT m.id,m.meeting_date,left(a.content,120000) AS content FROM meetings m
       JOIN meetings prior ON prior.id=$2 AND prior.id<>m.id AND cardinality(prior.projects)<=1 AND prior.projects=m.projects
       JOIN assets a ON a.workspace_id=$1 AND a.id=m.id
       JOIN LATERAL (SELECT r.metadata#>'{staged,stage2}' AS stage FROM mn_runs r
         WHERE r.workspace_id=$1 AND r.module='mn' AND r.state='succeeded' AND r.scope_kind='meeting'
         AND r.scope_id::text=m.id AND r.finished_at>=a.created_at
         ORDER BY r.finished_at DESC,r.id DESC LIMIT 1) last_run ON true
       WHERE last_run.stage->'errors'='[]'::jsonb AND last_run.stage->>'error' IS NULL
       AND last_run.stage->>'skipped' IS NULL AND NOT (m.id=ANY($5::text[]))
       AND NOT EXISTS(SELECT FROM mn_relations x WHERE x.workspace_id=$1 AND x.meeting_id::text=m.id AND x.layer='L2')
       ORDER BY m.meeting_date,m.id LIMIT 40`,
    [
      args.workspaceId,
      args.meetingId,
      args.meetingDate,
      Math.round(recallOptionsFromEnv().windowDays),
      rows.map((x) => x.meetingId),
    ],
  );
  const pool = args.deliveries.map((text, i) => ({ text, id: String(i) }));
  for (const m of later.rows) {
    const evidence = reportEvidence(buildStage0({ content: m.content ?? '' }).turns, pool);
    if (![...evidence.values()].some((match) => !match.ambiguous && match.strength >= 0.55)) continue;
    rows.push({ meetingId: String(m.id), meetingDate: new Date(m.meeting_date).toISOString() });
    if (rows.length > args.limit) break;
  }
}
