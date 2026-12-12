import type { FastifyInstance } from 'fastify';
import { isConnectionError } from '../../../db/connection.js';
import { buildViewMeta } from '../../../kernel/contracts/index.js';
import { authenticate } from '../../../middleware/auth.js';
import { requireSessionWorkspace, type MeetingNotesRouteCtx } from './context.js';

// 在用户时区按日历划分承诺。日期型截止日在当天结束前仍算本周待办。
// 计数与展开时的前三条来自同一快照，撤回的节点不会重新出现在待办里。
const todaySql = `
  WITH boundaries AS (
    SELECT date_trunc('day', now() AT TIME ZONE $2::text) AT TIME ZONE $2::text AS today,
           (date_trunc('week', now() AT TIME ZONE $2::text) + interval '1 week') AT TIME ZONE $2::text AS next_monday
  ), entries AS (
    SELECT CASE WHEN c.due_at < today THEN 'overdue'
                WHEN c.due_at < next_monday THEN 'due'
                ELSE 'otherCommitments' END AS bucket,
           c.id, c.text, c.meeting_id, c.due_at AS event_at, c.updated_at,
           COALESCE(p.canonical_name, c.raw_name) AS owner
      FROM mn_commitments c CROSS JOIN boundaries
      LEFT JOIN mn_people p ON p.id = c.person_id AND p.workspace_id = c.workspace_id
     WHERE c.workspace_id = $1::uuid AND c.node_status = 'active'
       AND c.state IN ('on_track', 'at_risk', 'slipped')
    UNION ALL
    SELECT CASE WHEN q.created_at < now() - interval '14 days' THEN 'unresolved'
                ELSE 'otherQuestions' END,
           q.id, q.text, COALESCE(q.last_raised_meeting_id, q.first_raised_meeting_id),
           q.created_at, q.updated_at, COALESCE(p.canonical_name, q.owner_raw_name)
      FROM mn_open_questions q
      LEFT JOIN mn_people p ON p.id = q.owner_person_id AND p.workspace_id = q.workspace_id
     WHERE q.workspace_id = $1::uuid AND q.node_status = 'active'
       AND q.status IN ('open', 'assigned', 'chronic')
    UNION ALL
    SELECT 'judgments', j.id, j.text, j.abstracted_from_meeting_id,
           j.created_at, j.updated_at, NULL
      FROM mn_judgments j
     WHERE j.workspace_id = $1::uuid AND j.node_status = 'active'
       AND j.created_at >= now() - interval '7 days'
  ), ranked AS (
    SELECT *, row_number() OVER (
      PARTITION BY bucket ORDER BY
        CASE WHEN bucket = 'judgments' THEN event_at END DESC, event_at, id
    ) AS row_number_in_bucket
    FROM entries
  )
  SELECT bucket, count(*)::int AS total, max(updated_at) AS updated_at,
         json_agg(json_build_object('id', id, 'text', text, 'meetingId', meeting_id,
                    'owner', owner, 'date', event_at) ORDER BY row_number_in_bucket)
           FILTER (WHERE row_number_in_bucket <= 3 AND bucket IN ('due','overdue','unresolved','judgments')) AS items
    FROM ranked
   GROUP BY bucket`;

export function registerTodayRoutes(app: FastifyInstance, { engine }: MeetingNotesRouteCtx) {
  app.get<{ Querystring: { timeZone?: string } }>('/today/stats', { preHandler: authenticate }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const workspaceId = requireSessionWorkspace(request, reply);
    if (!workspaceId) return;
    let timeZone: string;
    try {
      timeZone = new Intl.DateTimeFormat('en', { timeZone: request.query.timeZone }).resolvedOptions().timeZone;
    } catch {
      return reply.code(400).send({ code: 'INVALID_TIME_ZONE', message: '无法识别所选时区' });
    }
    try {
      const { rows } = await engine.deps.db.query(todaySql, [workspaceId, timeZone]);
      const buckets = new Map(rows.map(row => [row.bucket, row]));
      const count = (key: string) => Number(buckets.get(key)?.total ?? 0);
      const items = (key: string) => buckets.get(key)?.items ?? [];
      return {
        commitments: {
          total: count('due') + count('overdue') + count('otherCommitments'),
          dueThisWeek: count('due'), overdue: count('overdue'),
        },
        openQuestions: {
          total: count('unresolved') + count('otherQuestions'), longUnresolved: count('unresolved'),
        },
        newJudgments: { total: count('judgments') },
        previews: { due: items('due'), overdue: items('overdue'), unresolved: items('unresolved'), judgments: items('judgments') },
        meta: buildViewMeta(rows),
      };
    } catch (error) {
      if (!isConnectionError(error)) throw error;
      request.log.warn({ err: error }, 'today/stats degraded: database unavailable');
      return { meta: buildViewMeta([], { forceDegraded: true }) };
    }
  });
}
