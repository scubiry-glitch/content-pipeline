import type { FastifyInstance } from 'fastify';
import { visibleMeeting } from '../scope/visibility.js';
import { z } from 'zod';
import { isConnectionError } from '../../../db/connection.js';
import { buildViewMeta } from '../../../kernel/contracts/index.js';
import { authenticate } from '../../../middleware/auth.js';
import { requireSessionWorkspace, type MeetingNotesRouteCtx } from './context.js';

// 在用户时区按日历划分承诺。日期型截止日在当天结束前仍算本周待办。
// 计数与展开时的前三条来自同一快照，撤回的节点不会重新出现在待办里。
function todayQuery(paged: boolean) {
  // 在排名前限定分类。页码只截断聚合的条目，翻过最后一页时仍能返回正确总数。
  const filter = paged
    ? 'row_number_in_bucket > $4::bigint AND row_number_in_bucket <= $4::bigint + $5::int'
    : "row_number_in_bucket <= 3 AND bucket IN ('due','overdue','unresolved','judgments')";
  return `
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
       AND c.retracted_at IS NULL AND c.confidentiality IN ('public','internal')
       AND (c.meeting_id IS NULL OR ${visibleMeeting('c.meeting_id')})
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
    FROM entries ${paged ? 'WHERE bucket = $3' : ''}
  )
  SELECT bucket, count(*)::int AS total, max(updated_at) AS updated_at,
         json_agg(json_build_object('id', id, 'text', text, 'meetingId', meeting_id,
                    'owner', owner, 'date', event_at) ORDER BY row_number_in_bucket)
           FILTER (WHERE ${filter}) AS items
    FROM ranked
   GROUP BY bucket`;
}

const todaySql = todayQuery(false);
const followUpsSql = todayQuery(true);
const pageNumber = z.string().regex(/^\d+$/).transform(Number);
const followUpQuery = z.object({
  bucket: z.enum(['overdue', 'due', 'unresolved', 'judgments']),
  timeZone: z.string().optional(),
  offset: pageNumber.pipe(z.number().int().min(0).max(2147483647)).default('0'),
  limit: pageNumber.pipe(z.number().int().min(1).max(100)).default('30'),
}).strict();

function resolveTimeZone(timeZone?: string) {
  try {
    return new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

// 按完成时间找最近五场，同场只认最新一次未归档的成功运行。先限制五条再去重会漏掉高频补跑的情况。
// 运行和会议的 metadata 可能很大。OFFSET 0 将排序和逐条排重保留为独立步骤，
// 配合 LATERAL 主键查会议，凑齐五场即停，避免全库解压 JSONB 判断归档状态。
const recentSql = `
  WITH successes AS NOT MATERIALIZED (
    SELECT r.id, r.scope_id, r.finished_at, r.metadata
      FROM mn_runs r
     WHERE r.workspace_id = $1::uuid
       AND r.module = 'mn' AND r.scope_kind = 'meeting' AND r.state = 'succeeded'
       AND r.scope_id IS NOT NULL AND r.finished_at IS NOT NULL
  )
  SELECT a.id, a.title, r.finished_at
    FROM (
      SELECT id, scope_id, finished_at, metadata FROM successes
       ORDER BY finished_at DESC, scope_id, id DESC OFFSET 0
    ) r
    CROSS JOIN LATERAL (
      SELECT a.id, COALESCE(NULLIF(btrim(a.title), ''), NULLIF(btrim(a.metadata->>'title'), '')) AS title
        FROM assets a
       WHERE a.workspace_id = $1::uuid AND a.id::text = r.scope_id::text
         AND a.is_deleted IS NOT TRUE AND (a.metadata->>'archived')::boolean IS NOT TRUE
         AND (a.type IN ('meeting_note', 'meeting_minutes') OR a.metadata ? 'meeting_kind')
       LIMIT 1
    ) a
   WHERE (r.metadata->>'archived')::boolean IS NOT TRUE
     AND NOT EXISTS (
       SELECT 1 FROM successes newer
        WHERE newer.scope_id = r.scope_id
          AND (newer.finished_at, newer.id) > (r.finished_at, r.id)
          AND (newer.metadata->>'archived')::boolean IS NOT TRUE
       OFFSET 0
     )
   ORDER BY r.finished_at DESC, r.scope_id, r.id DESC
   LIMIT 5`;

export function registerTodayRoutes(app: FastifyInstance, { engine }: MeetingNotesRouteCtx) {
  app.get<{ Querystring: { timeZone?: string } }>('/today/stats', { preHandler: authenticate }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const workspaceId = requireSessionWorkspace(request, reply);
    if (!workspaceId) return;
    const timeZone = resolveTimeZone(request.query.timeZone);
    if (!timeZone) return reply.code(400).send({ code: 'INVALID_TIME_ZONE', message: '无法识别所选时区' });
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

  app.get('/today/follow-ups', { preHandler: authenticate }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const workspaceId = requireSessionWorkspace(request, reply);
    if (!workspaceId) return;
    const parsed = followUpQuery.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ code: 'INVALID_QUERY', message: '跟进类别或分页参数无效' });
    const { bucket, offset, limit } = parsed.data;
    const timeZone = resolveTimeZone(parsed.data.timeZone);
    if (!timeZone) return reply.code(400).send({ code: 'INVALID_TIME_ZONE', message: '无法识别所选时区' });
    try {
      const { rows } = await engine.deps.db.query(followUpsSql, [workspaceId, timeZone, bucket, offset, limit]);
      return { items: rows[0]?.items ?? [], total: Number(rows[0]?.total ?? 0), meta: buildViewMeta(rows) };
    } catch (error) {
      if (!isConnectionError(error)) throw error;
      request.log.warn({ err: error }, 'today/follow-ups degraded: database unavailable');
      return { items: [], total: 0, meta: buildViewMeta([], { forceDegraded: true }) };
    }
  });

  app.get('/today/recent', { preHandler: authenticate }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const workspaceId = requireSessionWorkspace(request, reply);
    if (!workspaceId) return;
    try {
      const { rows } = await engine.deps.db.query(recentSql, [workspaceId]);
      return {
        items: rows.map(row => ({ id: row.id, title: row.title, finishedAt: row.finished_at })),
        meta: buildViewMeta(rows.map(row => ({ updated_at: row.finished_at }))),
      };
    } catch (error) {
      if (!isConnectionError(error)) throw error;
      request.log.warn({ err: error }, 'today/recent degraded: database unavailable');
      return { items: [], meta: buildViewMeta([], { forceDegraded: true }) };
    }
  });
}
