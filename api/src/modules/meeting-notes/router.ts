// Meeting Notes — Fastify 路由适配层
// PR1: /health + 模块自检
// PR2: /sources/*（ingest 路由）
// PR3: /ingest/parse + /meetings/:id/axes + /meetings/:id/detail + /compute/axis
// PR4: /scopes + /runs + /versions + /crosslinks

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RUN_MODES, RunMode, parseRunMode } from './types.js';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { MeetingNotesEngine } from './MeetingNotesEngine.js';
import { meetingNotesRoutes as ingestRoutes } from './ingest/routes.js';
import { createMeetingChatRoutes } from './meetingChat.js';
import { authenticate, requireSuperAdmin } from '../../middleware/auth.js';
import { isConnectionError } from '../../db/connection.js';
import { AXIS_SUBDIMS } from './axes/registry.js';
import { assertRowInWorkspace, currentWorkspaceId, requireWorkspaceId } from '../../db/repos/withWorkspace.js';
import { subscribe, unsubscribe } from './runs/runStreamRegistry.js';
import { salvageTruncatedJson } from './runs/oneshotRunner.js';
import { getLLMRouter } from '../../providers/index.js';
import { importSharedMeeting, ImportSharedMeetingError } from './services/import.js';
import { writeAuditEvent, type AuditEvent } from '../../services/auth/audit.js';
import { createRateLimiter } from '../../utils/inMemoryRateLimit.js';
import {
  listMergeCandidates, approveMergeCandidate, rejectMergeCandidate,
} from './review/entityReviewService.js';
import {
  listUnresolvedMentions, resolveUnresolvedMention, bindUnresolvedMention,
  createPersonFromMention, ignoreUnresolvedMention, rejectMentionCandidate,
} from './review/unresolvedReviewService.js';
import {
  scanPeopleDuplicates, listPeopleMergeCandidates, approvePeopleMergeCandidate,
  rejectPeopleMergeCandidate, mergePeopleLogged, undoPeopleMerge, listMergeLog,
} from './review/peopleMergeService.js';
import { listPeopleRoster, getPersonMeetings } from './review/peopleRosterService.js';
import { listRelationsForReview, confirmRelation, rejectRelation } from './review/relationReviewService.js';
import { mergeContentEntities } from '../content-library/consolidation/mergeEntities.js';
import { ensurePersonByName } from './parse/participantExtractor.js';
import { reassignMeetingPerson } from './review/reassignMeetingPerson.js';
import {
  confirmMeetingParticipantBinding,
  listMeetingParticipantReview,
} from './review/meetingParticipantIdentity.js';

// 单进程内存限速:每个 user 1h 内最多 60 次 import (够正常使用,挡住脚本扫库)
// 多实例部署时这只能起到 N×60 的效果,等需要再换 redis 计数器
const importRateLimiter = createRateLimiter({ max: 60, windowMs: 60 * 60 * 1000 });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// P1 闸门 #3 阈值：scope 下所有 meetings.content 总字数 < 此值即拒绝重算
// （避免用户点了重算才发现 transcript 没上传，silent succeeded 空集覆盖）
// 使用函数而非模块级常量，避免 esbuild/tsx 将 import 提升导致 dotenv 尚未加载时求值
function getMinTranscriptChars() { return parseInt(process.env.MN_MIN_TRANSCRIPT_CHARS ?? '2000', 10); }

function safeJson(s: string): any {
  try { return JSON.parse(s); } catch { return null; }
}

async function resolveScopeUuid(db: any, idOrSlug: string): Promise<string | null> {
  if (UUID_RE.test(idOrSlug)) return idOrSlug;
  const r = await db.query(`SELECT id FROM mn_scopes WHERE slug = $1 LIMIT 1`, [idOrSlug]);
  return r.rows[0]?.id ?? null;
}

/** P1 闸门 helper：列出 scope 下所有 meeting asset.id（assets.id 是 varchar） */
async function collectMeetingsInScope(
  db: any,
  scope: { kind: string; id?: string | null },
): Promise<string[]> {
  if (scope.kind === 'meeting') return scope.id ? [scope.id] : [];
  if (scope.kind === 'library') {
    const r = await db.query(
      `SELECT id FROM assets
        WHERE type = 'meeting_note' OR type = 'meeting_minutes' OR (metadata ? 'meeting_kind')`,
    );
    return r.rows.map((row: any) => String(row.id));
  }
  // project / client / topic
  if (!scope.id) return [];
  const r = await db.query(
    `SELECT meeting_id::text AS meeting_id FROM mn_scope_members WHERE scope_id = $1`,
    [scope.id],
  );
  return r.rows.map((row: any) => row.meeting_id);
}

function emptyAxes(meetingId: string) {
  return {
    meetingId,
    people: {
      commitments: [],
      role_trajectory: [],
      speech_quality: [],
      silence_signals: [],
    },
    projects: {
      decisions: [],
      assumptions: [],
      open_questions: [],
      risks: [],
    },
    knowledge: {
      judgments: [],
      mental_models: [],
      cognitive_biases: [],
      counterfactuals: [],
      evidence_grades: null,
    },
    meta: {
      decision_quality: null,
      meeting_necessity: null,
      affect_curve: null,
    },
  };
}

function getMeetingRunModelHint(mode: RunMode): string {
  // multi-axis / api-oneshot 都经由 meeting-notes deps.llm（taskType=expert_library）路由。
  // 默认首选 volcano-engine/deepseek-v3-2-251201，失败回退 siliconflow/DeepSeek-V3.2。
  if (mode === 'api-oneshot') {
    if (process.env.MN_ONESHOT_MODEL && process.env.MN_ONESHOT_MODEL.trim()) {
      return process.env.MN_ONESHOT_MODEL.trim();
    }
    return 'deepseek-v3-2-251201 (volcano-engine, fallback: Pro/deepseek-ai/DeepSeek-V3.2)';
  }
  if (mode === 'multi-axis') {
    return 'deepseek-v3-2-251201 (volcano-engine, fallback: Pro/deepseek-ai/DeepSeek-V3.2)';
  }
  if (mode === 'staged') {
    // staged Stage0-5 走 deps.llm（LLMRouter mn 路由），模型名不落 run；
    // 允许 MN_STAGED_MODEL 覆盖展示文案，避免 fallback 到 CLI 文案造成误导。
    if (process.env.MN_STAGED_MODEL && process.env.MN_STAGED_MODEL.trim()) {
      return process.env.MN_STAGED_MODEL.trim();
    }
    return 'LLM router (mn 路由 · staged Stage 0–5)';
  }
  return 'Claude Code CLI session model';
}

export function createRouter(engine: MeetingNotesEngine): FastifyPluginAsync {
  return async function meetingNotesRouter(fastify: FastifyInstance) {
    // Workspace 守卫: 按 URL 路径分派到对应表的 ws 校验, 跨 ws 一律 404
    // 涵盖 /meetings/:id (assets), /scopes/:id (mn_scopes), /people/:id (mn_people),
    //      /runs/:id (mn_runs), /schedules/:id (mn_schedules)
    // api-key 路径无 workspace 跳过 (admin 全局视图)
    fastify.addHook('preHandler', async (request, reply) => {
      const params = (request.params as Record<string, string> | undefined) ?? {};
      const id = params.id;
      if (!id) return;

      // Plugin 挂载在 /api/v1/meeting-notes 之下, 用 url 检测 collection 段
      // request.url 包含 query string, 先剥掉
      const fullUrl = (request.url || '').split('?')[0];
      // 去掉挂载 prefix; 保险起见允许任意前缀, 用 indexOf 查找最后一个集合段
      const seg = fullUrl.split('/').filter(Boolean); // [api, v1, meeting-notes, meetings, <id>, detail?]
      const idxId = seg.indexOf(id);
      if (idxId <= 0) return;
      const collection = seg[idxId - 1];

      let table: string | null = null;
      const idCol = 'id';
      switch (collection) {
        case 'meetings':  table = 'assets'; break;
        case 'scopes':    table = 'mn_scopes'; break;
        case 'people':    table = 'mn_people'; break;
        case 'runs':      table = 'mn_runs'; break;
        case 'schedules': table = 'mn_schedules'; break;
        default: return;
      }

      if (!request.auth) {
        await authenticate(request, reply);
        if (reply.sent) return;
      }
      const wsId = currentWorkspaceId(request);
      if (!wsId) return;

      // assets.id 是 varchar (e.g. UUID 或 'asset_xxx')；其它 mn_* 是 uuid
      // assertRowInWorkspace 用 text 绑定 + Postgres 自动 cast
      // GET → read 模式 (允许 is_shared workspace 的行); 其他方法 → write 模式 (严格当前 ws)
      const mode = request.method === 'GET' ? 'read' : 'write';
      try {
        const ok = await assertRowInWorkspace(table, idCol, id, wsId, mode);
        if (!ok) {
          reply.code(404).send({ error: 'Not Found' });
        }
      } catch {
        // UUID 格式错误等 — 当作不存在
        reply.code(404).send({ error: 'Not Found' });
      }
    });

    // --------------------------------------------------------
    // Health & module info
    // --------------------------------------------------------
    fastify.get('/health', async () => engine.health());

    fastify.get('/', async () => ({
      module: 'meeting-notes',
      version: '0.4.0-runs',
      status: 'runs-online',
      endpoints: {
        health: 'GET /health',
        todayStats: 'GET /today/stats',
        sources: '/sources/* (PR2)',
        parse: 'POST /ingest/parse (PR3)',
        meetingAxes: 'GET /meetings/:id/axes (PR3)',
        meetingDetail: 'GET /meetings/:id/detail?view=A|B|C (PR3)',
        computeAxis: 'POST /compute/axis (PR3)',
        scopes: '/scopes/* (PR4)',
        runs: '/runs/* (PR4)',
        versions: '/versions/* (PR4)',
        crosslinks: 'GET /crosslinks (PR4)',
      },
    }));

    // --------------------------------------------------------
    // /today 页面底部 3 张 mini-stat 的数据源
    //   - 待验证承诺 = mn_commitments WHERE state IN (on_track,at_risk)
    //                  · 本周到期 = + due_at <= NOW()+7d
    //   - 开放问题   = mn_open_questions WHERE status IN (open,assigned,chronic)
    //                  · 超 2 周未决 = + created_at < NOW()-14d
    //   - 新入库判断 = mn_judgments WHERE created_at >= NOW()-7d (本周新增)
    // 全部按当前 workspace + is_shared 过滤，DB 不可达时降级为 0。
    // --------------------------------------------------------
    fastify.get('/today/stats', { preHandler: authenticate }, async (request) => {
      const wsId = currentWorkspaceId(request);
      const empty = {
        commitments:   { total: 0, dueThisWeek: 0 },
        openQuestions: { total: 0, longUnresolved: 0 },
        newJudgments:  { total: 0 },
      };
      try {
        const wsCond = `(
          $1::uuid IS NULL
          OR workspace_id = $1::uuid
          OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared)
        )`;
        const [cmt, oq, jg] = await Promise.all([
          engine.deps.db.query(
            `SELECT
               COUNT(*) FILTER (WHERE state IN ('on_track','at_risk'))                                              AS total,
               COUNT(*) FILTER (WHERE state IN ('on_track','at_risk') AND due_at IS NOT NULL
                                  AND due_at <= NOW() + INTERVAL '7 days')                                          AS due_this_week
               FROM mn_commitments
              WHERE ${wsCond}`,
            [wsId],
          ),
          engine.deps.db.query(
            `SELECT
               COUNT(*) FILTER (WHERE status IN ('open','assigned','chronic'))                                      AS total,
               COUNT(*) FILTER (WHERE status IN ('open','assigned','chronic')
                                  AND created_at < NOW() - INTERVAL '14 days')                                      AS long_unresolved
               FROM mn_open_questions
              WHERE ${wsCond}`,
            [wsId],
          ),
          engine.deps.db.query(
            `SELECT COUNT(*)::int AS total
               FROM mn_judgments
              WHERE created_at >= NOW() - INTERVAL '7 days'
                AND ${wsCond}`,
            [wsId],
          ),
        ]);
        return {
          commitments: {
            total: Number(cmt.rows[0]?.total ?? 0),
            dueThisWeek: Number(cmt.rows[0]?.due_this_week ?? 0),
          },
          openQuestions: {
            total: Number(oq.rows[0]?.total ?? 0),
            longUnresolved: Number(oq.rows[0]?.long_unresolved ?? 0),
          },
          newJudgments: {
            total: Number(jg.rows[0]?.total ?? 0),
          },
        };
      } catch (error) {
        if (isConnectionError(error)) {
          request.log.warn({ err: error }, 'today/stats degraded: database unavailable');
          return empty;
        }
        throw error;
      }
    });

    // --------------------------------------------------------
    // Ingest routes (PR2)
    // --------------------------------------------------------
    await fastify.register(ingestRoutes, { pathPrefix: '/sources', engine });

    // --------------------------------------------------------
    // Meeting Chat (resume Claude CLI session for /b 抽屉)
    // GET /meetings/:id/chat/history · POST /meetings/:id/chat/stream
    // --------------------------------------------------------
    await fastify.register(createMeetingChatRoutes(engine));

    // --------------------------------------------------------
    // Meetings CRUD (list + create, detail in /meetings/:id/*)
    // --------------------------------------------------------
    fastify.get('/meetings', { preHandler: authenticate }, async (request) => {
      const q = request.query as { limit?: string; status?: string };
      const limit = Math.min(100, parseInt(q.limit ?? '50', 10));
      // ?status=active（默认 · 排除归档）/ archived（仅归档）/ all（全部）
      const status = q.status === 'archived' || q.status === 'all' ? q.status : 'active';
      const wsId = currentWorkspaceId(request);
      try {
        const r = await engine.deps.db.query(
          `SELECT
           a.id,
           COALESCE(a.title, a.metadata->>'title', 'Untitled') AS title,
           a.metadata->>'meeting_kind' AS meeting_kind,
           a.created_at,
           a.metadata AS metadata,
           COALESCE((a.metadata->>'archived')::boolean, false) AS archived,
           a.metadata->>'archived_at' AS archived_at,
           -- claude-cli 模式跑过的 meeting 在 metadata.claudeSession.sessionId 留下 UUID
           a.metadata->'claudeSession'->>'sessionId' AS claude_session_id,
           -- 会议实际发生时间：优先 occurred_at，回退 analysis.date（可能只有日期），最后 NULL
           COALESCE(a.metadata->>'occurred_at', a.metadata->'analysis'->>'date') AS occurred_at,
           -- 与会人数：四级兜底
           --   1) metadata.attendee_count（整数字符串）
           --   2) metadata.analysis 是 jsonb object → analysis.participants 数组长度
           --   3) metadata.analysis 是 jsonb string（stringified JSON）→ 解析后取
           --   4) mn_speech_quality 表 distinct person_id（axes 跑过但 analysis 未回写时）
           COALESCE(
             CASE WHEN a.metadata->>'attendee_count' ~ '^-?\d+$'
                    THEN (a.metadata->>'attendee_count')::int
                  ELSE NULL END,
             CASE WHEN jsonb_typeof(a.metadata->'analysis'->'participants') = 'array'
                    THEN jsonb_array_length(a.metadata->'analysis'->'participants')
                  ELSE NULL END,
             CASE WHEN jsonb_typeof(a.metadata->'analysis') = 'string'
                    THEN (
                      SELECT jsonb_array_length(p.parsed->'participants')
                      FROM (SELECT (a.metadata->>'analysis')::jsonb AS parsed) p
                      WHERE jsonb_typeof(p.parsed->'participants') = 'array'
                    )
                  ELSE NULL END,
             NULLIF(
               (SELECT COUNT(DISTINCT person_id)::int FROM mn_speech_quality
                WHERE meeting_id::text = a.id::text),
               0
             )
           ) AS attendee_count,
           -- 时长（分钟）：两级兜底
           --   1) metadata.duration_min（整数 / 小数字符串都吃 · floor 后转 int）
           --   2) mn_affect_curve.samples 最后一个样本的 t_sec / 60
           COALESCE(
             CASE WHEN a.metadata->>'duration_min' ~ '^-?\d+(\.\d+)?$'
                    THEN FLOOR((a.metadata->>'duration_min')::numeric)::int
                  ELSE NULL END,
             (
               SELECT FLOOR(((samples->-1->>'t_sec')::numeric) / 60)::int
               FROM mn_affect_curve
               WHERE meeting_id::text = a.id::text
                 AND jsonb_typeof(samples) = 'array'
                 AND jsonb_array_length(samples) > 0
             )
           ) AS duration_min,
           (SELECT row_to_json(rr) FROM (
             SELECT id, state, axis, finished_at, error_message
             FROM mn_runs WHERE scope_kind='meeting' AND scope_id::text = a.id::text
             ORDER BY created_at DESC LIMIT 1
           ) rr) AS last_run,
           COALESCE(
             (SELECT json_agg(json_build_object(
               'scopeId', s.id, 'kind', s.kind, 'name', s.name, 'slug', s.slug
             ) ORDER BY sm.bound_at DESC)
             FROM mn_scope_members sm
            JOIN mn_scopes s ON s.id::text = sm.scope_id::text
             WHERE sm.meeting_id::text = a.id::text),
             '[]'::json
           ) AS scope_bindings
         FROM assets a
         WHERE (a.type = 'meeting_note' OR (a.metadata ? 'meeting_kind'))
           AND (
             $2::text = 'all'
             OR ($2::text = 'active'   AND COALESCE((a.metadata->>'archived')::boolean, false) = false)
             OR ($2::text = 'archived' AND COALESCE((a.metadata->>'archived')::boolean, false) = true)
           )
           AND (
             $3::uuid IS NULL
             OR a.workspace_id = $3::uuid
             OR a.workspace_id IN (SELECT id FROM workspaces WHERE is_shared)
           )
         ORDER BY a.created_at DESC
         LIMIT $1`,
          [limit, status, wsId],
        );
        // library-scoped runs (not attached to a specific meeting asset)
        const libR = await engine.deps.db.query(
          `SELECT id, scope_kind, axis, state, created_at, finished_at, error_message, metadata
         FROM mn_runs
         WHERE scope_kind = 'library'
           AND (
             $2::uuid IS NULL
             OR workspace_id = $2::uuid
             OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared)
           )
         ORDER BY created_at DESC LIMIT $1`,
          [Math.min(limit, 20), wsId],
        );

        // Phase 16 · 库列表 mini-stat：count tension / consensus / divergence
        // 单独查 · 表未迁移时静默降级为 0，不影响 /meetings 主响应
        const meetingIds: string[] = (r.rows as any[]).map((row) => String(row.id));
        const counts: Record<string, { tension: number; consensus: number; divergence: number }> = {};
        if (meetingIds.length > 0) {
          const [tensionRes, consensusRes] = await Promise.allSettled([
            engine.deps.db.query(
              `SELECT meeting_id::text AS meeting_id, COUNT(*)::int AS n
                 FROM mn_tensions
                WHERE meeting_id = ANY($1::uuid[])
                GROUP BY meeting_id`,
              [meetingIds],
            ),
            engine.deps.db.query(
              `SELECT meeting_id::text AS meeting_id, kind, COUNT(*)::int AS n
                 FROM mn_consensus_items
                WHERE meeting_id = ANY($1::uuid[])
                  AND kind IN ('consensus', 'divergence')
                GROUP BY meeting_id, kind`,
              [meetingIds],
            ),
          ]);
          const ensure = (id: string) => {
            if (!counts[id]) counts[id] = { tension: 0, consensus: 0, divergence: 0 };
            return counts[id];
          };
          if (tensionRes.status === 'fulfilled') {
            for (const row of (tensionRes.value as any).rows) ensure(String(row.meeting_id)).tension = Number(row.n) || 0;
          }
          if (consensusRes.status === 'fulfilled') {
            for (const row of (consensusRes.value as any).rows) {
              const slot = ensure(String(row.meeting_id));
              if (row.kind === 'consensus') slot.consensus = Number(row.n) || 0;
              else if (row.kind === 'divergence') slot.divergence = Number(row.n) || 0;
            }
          }
        }
        // JSON fallback：metadata.analysis.{tension,consensus} 旧路径写入时
        // 取数组长度填补为 0 的字段；consensus JSON 是合并数组，按 type 字段拆分
        const items = (r.rows as any[]).map((row) => {
          const id = String(row.id);
          const c = counts[id] ?? { tension: 0, consensus: 0, divergence: 0 };
          const analysis = row.metadata?.analysis;
          if (analysis && typeof analysis === 'object') {
            if (c.tension === 0 && Array.isArray(analysis.tension)) c.tension = analysis.tension.length;
            if (c.consensus === 0 && c.divergence === 0 && Array.isArray(analysis.consensus)) {
              for (const it of analysis.consensus) {
                const k = it && typeof it === 'object' ? (it as any).kind ?? (it as any).type : null;
                if (k === 'divergence') c.divergence += 1;
                else c.consensus += 1;
              }
            }
          }
          // metadata 字段对前端无用，剥离回历史响应形状
          const { metadata: _drop, ...rest } = row;
          return { ...rest, tension_count: c.tension, consensus_count: c.consensus, divergence_count: c.divergence };
        });
        return { items, libraryRuns: libR.rows };
      } catch (error) {
        if (isConnectionError(error)) {
          request.log.warn({ err: error }, 'meeting list degraded: database unavailable');
          return { items: [], libraryRuns: [] };
        }
        throw error;
      }
    });

    fastify.post('/meetings', { preHandler: authenticate }, async (request, reply) => {
      const body = request.body as { title?: string; meetingKind?: string; metadata?: Record<string, unknown> };
      const meta = { meeting_kind: body.meetingKind ?? 'general', ...(body.metadata ?? {}) };
      const wsId = currentWorkspaceId(request);
      const r = wsId
        ? await engine.deps.db.query(
            `INSERT INTO assets (id, type, title, content, content_type, metadata, workspace_id)
             VALUES (gen_random_uuid(), 'meeting_note', $1, '', 'meeting_note', $2::jsonb, $3)
             RETURNING id, title, created_at, metadata`,
            [body.title ?? 'New Meeting', JSON.stringify(meta), wsId],
          )
        : await engine.deps.db.query(
            `INSERT INTO assets (id, type, title, content, content_type, metadata)
             VALUES (gen_random_uuid(), 'meeting_note', $1, '', 'meeting_note', $2::jsonb)
             RETURNING id, title, created_at, metadata`,
            [body.title ?? 'New Meeting', JSON.stringify(meta)],
          );
      reply.status(201);
      return r.rows[0];
    });

    /**
     * POST /meetings/import-json
     * 直接导入一份完整的 ANALYSIS JSON（跳过 LLM 流水线）。
     *
     * 入参 body:
     *   {
     *     title?: string,                // 缺省 'Imported meeting'
     *     meetingKind?: string,          // 缺省 'general'
     *     date?: string,                 // 'YYYY-MM-DD'，可选
     *     participants?: Array<{id,name,role?,initials?,tone?,speakingPct?}>,
     *     analysis: AnalysisObject       // 必填；或顶层就是 AnalysisObject 的 shape
     *   }
     * 兼容形态：若 body 顶层带 summary 字段（不带 analysis 包装），则把整个 body 当 analysis。
     *
     * 行为：
     *   - 创建新 asset (type='meeting_note')
     *   - 把 analysis 写到 metadata.analysis（带 _generated.by='json-import' + manualOverride=true，
     *     防止后续 compose-analysis / recompose 覆盖）
     *   - 写 metadata.participants（若有）/ meeting date / meeting_kind
     *   - 返回 { id, title, created_at }
     */
    fastify.post('/meetings/import-json', { preHandler: authenticate }, async (request, reply) => {
      const raw = (request.body ?? {}) as Record<string, unknown>;
      // 兼容两种形态：{ analysis: {...} } 或 直接 { summary: {...}, tension: [...] }
      const analysis: any = raw && typeof (raw as any).analysis === 'object' && (raw as any).analysis
        ? (raw as any).analysis
        : (raw && typeof (raw as any).summary === 'object' ? raw : null);
      if (!analysis || typeof analysis !== 'object' || typeof (analysis as any).summary !== 'object') {
        reply.status(400);
        return {
          ok: false,
          error: 'Bad Request',
          message: 'JSON must contain an analysis object with a summary field (either at top level or under .analysis)',
        };
      }
      // 基本 shape 校验：summary 必须是对象；tension/newCognition/focusMap/consensus/crossView 若存在必须是数组
      for (const k of ['tension', 'newCognition', 'focusMap', 'consensus', 'crossView']) {
        if ((analysis as any)[k] !== undefined && !Array.isArray((analysis as any)[k])) {
          reply.status(400);
          return { ok: false, error: 'Bad Request', message: `analysis.${k} must be an array` };
        }
      }

      const title = typeof (raw as any).title === 'string' && (raw as any).title.trim()
        ? String((raw as any).title)
        : (typeof (analysis as any).title === 'string' ? String((analysis as any).title) : 'Imported meeting');
      const meetingKind = typeof (raw as any).meetingKind === 'string' && (raw as any).meetingKind.trim()
        ? String((raw as any).meetingKind)
        : 'general';
      const date = typeof (raw as any).date === 'string' && (raw as any).date.trim()
        ? String((raw as any).date)
        : (typeof (analysis as any).date === 'string' ? String((analysis as any).date) : null);
      const participants = Array.isArray((raw as any).participants)
        ? (raw as any).participants
        : (Array.isArray((analysis as any).participants) ? (analysis as any).participants : null);

      // 标记导入来源，避免被后续 recompose 覆盖
      const stampedAnalysis = {
        ...analysis,
        _generated: {
          by: 'json-import' as const,
          at: new Date().toISOString(),
          phase: 1 as const,
        },
        manualOverride: true,
      };

      const meta: Record<string, unknown> = {
        meeting_kind: meetingKind,
        analysis: stampedAnalysis,
      };
      if (participants) meta.participants = participants;
      if (date) meta.meeting_date = date;

      try {
        const wsId = currentWorkspaceId(request);
        const r = wsId
          ? await engine.deps.db.query(
              `INSERT INTO assets (id, type, title, content, content_type, metadata, workspace_id)
               VALUES (gen_random_uuid(), 'meeting_note', $1, '', 'meeting_note', $2::jsonb, $3)
               RETURNING id, title, created_at`,
              [title, JSON.stringify(meta), wsId],
            )
          : await engine.deps.db.query(
              `INSERT INTO assets (id, type, title, content, content_type, metadata)
               VALUES (gen_random_uuid(), 'meeting_note', $1, '', 'meeting_note', $2::jsonb)
               RETURNING id, title, created_at`,
              [title, JSON.stringify(meta)],
            );
        reply.status(201);
        return {
          ok: true,
          id: r.rows[0].id as string,
          title: r.rows[0].title as string,
          created_at: r.rows[0].created_at as string,
          imported: {
            tension: Array.isArray(analysis.tension) ? analysis.tension.length : 0,
            newCognition: Array.isArray(analysis.newCognition) ? analysis.newCognition.length : 0,
            focusMap: Array.isArray(analysis.focusMap) ? analysis.focusMap.length : 0,
            consensus: Array.isArray(analysis.consensus) ? analysis.consensus.length : 0,
            crossView: Array.isArray(analysis.crossView) ? analysis.crossView.length : 0,
            participants: participants ? participants.length : 0,
          },
        };
      } catch (e) {
        request.log.warn({ err: e }, 'meetings/import-json failed');
        reply.status(500);
        return { ok: false, error: 'Internal Error', message: (e as Error).message };
      }
    });

    fastify.put('/meetings/:id', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) {
        reply.status(404);
        return { error: 'Not Found' };
      }
      const body = request.body as { title?: string };
      const nextTitle = typeof body?.title === 'string' ? body.title.trim() : '';
      if (!nextTitle) {
        reply.status(400);
        return { error: 'Bad Request', message: 'title is required' };
      }
      const r = await engine.deps.db.query(
        `UPDATE assets
            SET title = $1,
                updated_at = NOW()
          WHERE id::text = $2::text
          RETURNING id, title, created_at, updated_at`,
        [nextTitle, id],
      );
      if ((r as any).rowCount === 0) {
        reply.status(404);
        return { error: 'Not Found' };
      }
      return r.rows[0];
    });

    // 归档（逻辑删除） · metadata.archived=true + archived_at；列表默认隐藏
    fastify.post('/meetings/:id/archive', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
      const r = await engine.deps.db.query(
        `UPDATE assets
            SET metadata = COALESCE(metadata, '{}'::jsonb)
                            || jsonb_build_object('archived', true,
                                                  'archived_at', NOW()::text),
                updated_at = NOW()
          WHERE id::text = $1::text
            AND (type = 'meeting_note' OR (metadata ? 'meeting_kind'))
          RETURNING id, title, updated_at`,
        [id],
      );
      if ((r as any).rowCount === 0) { reply.status(404); return { error: 'Not Found' }; }
      return { ...r.rows[0], archived: true };
    });

    // 取消归档 · 移除 archived / archived_at 标记
    fastify.post('/meetings/:id/unarchive', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
      const r = await engine.deps.db.query(
        `UPDATE assets
            SET metadata = (COALESCE(metadata, '{}'::jsonb) - 'archived' - 'archived_at'),
                updated_at = NOW()
          WHERE id::text = $1::text
            AND (type = 'meeting_note' OR (metadata ? 'meeting_kind'))
          RETURNING id, title, updated_at`,
        [id],
      );
      if ((r as any).rowCount === 0) { reply.status(404); return { error: 'Not Found' }; }
      return { ...r.rows[0], archived: false };
    });

    // 物理删除 · 不可恢复
    // 清理顺序：先 mn_* 表（无 FK 的会成为孤儿，FK CASCADE 表会随 assets 删除自动清理）
    // 表未迁移（42P01）静默跳过；任一步失败但已删除部分仍向前推进，最终 DELETE FROM assets。
    fastify.delete('/meetings/:id', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
      const probe = await engine.deps.db.query(
        `SELECT id FROM assets
          WHERE id::text = $1::text
            AND (type = 'meeting_note' OR (metadata ? 'meeting_kind'))
          LIMIT 1`,
        [id],
      );
      if ((probe as any).rowCount === 0) { reply.status(404); return { error: 'Not Found' }; }

      const childTables = [
        // 001: scope memberships
        'mn_scope_members',
        // 002: people axis
        'mn_speech_quality', 'mn_silence_signals', 'mn_role_trajectory_points', 'mn_commitments',
        // 003: projects axis
        'mn_decisions', 'mn_assumptions',
        // 004: knowledge axis
        'mn_judgments', 'mn_cognitive_biases', 'mn_counterfactuals', 'mn_evidence_grades',
        'mn_mental_model_invocations',
        // 005: meta axis
        'mn_meeting_necessity', 'mn_decision_quality', 'mn_affect_curve',
        // 010 (FK CASCADE) 也手动删一遍 · 防 FK 缺失或测试库只迁了 010 的状态
        'mn_consensus_items', 'mn_focus_map', 'mn_tensions',
      ];
      for (const t of childTables) {
        try {
          await engine.deps.db.query(`DELETE FROM ${t} WHERE meeting_id::text = $1::text`, [id]);
        } catch (e: any) {
          // 42P01: undefined_table（迁移未跑）→ 跳过
          if (e?.code !== '42P01') {
            request.log.warn({ table: t, err: e }, 'meeting delete: child cleanup failed (continuing)');
          }
        }
      }
      // 兜底：mn_runs 由 scope_kind/scope_id 关联；同步清理本会议挂的 run 记录
      try {
        await engine.deps.db.query(
          `DELETE FROM mn_runs WHERE scope_kind = 'meeting' AND scope_id::text = $1::text`,
          [id],
        );
      } catch (e: any) {
        if (e?.code !== '42P01') {
          request.log.warn({ err: e }, 'meeting delete: mn_runs cleanup failed (continuing)');
        }
      }

      await engine.deps.db.query(`DELETE FROM assets WHERE id::text = $1::text`, [id]);
      return { ok: true };
    });

    // --------------------------------------------------------
    // Meeting Shares (分享链接)
    // --------------------------------------------------------

    /** POST /meetings/:id/shares — 创建分享链接 */
    fastify.post('/meetings/:id/shares', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = request.body as { mode?: string; targets?: string[]; expiresAt?: string } | null ?? {};
      const mode = body.mode === 'targeted' ? 'targeted' : 'link';
      const targets = Array.isArray(body.targets) ? body.targets.filter((e) => typeof e === 'string') : [];
      const expiresAt = body.expiresAt ?? null;
      const userId = request.auth?.user?.id;
      const createdBy = typeof userId === 'string' && userId !== 'api-key' ? userId : null;

      const result = await engine.deps.db.query(
        `INSERT INTO mn_meeting_shares (meeting_id, mode, targets, created_by, expires_at)
         VALUES ($1, $2, $3::jsonb, $4, $5)
         RETURNING id, share_token, mode, targets, created_by, created_at, expires_at`,
        [id, mode, JSON.stringify(targets), createdBy, expiresAt],
      );
      reply.code(201);
      return result.rows[0];
    });

    /** GET /meetings/:id/shares — 列出该会议的所有分享链接 */
    fastify.get('/meetings/:id/shares', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      const result = await engine.deps.db.query(
        `SELECT id, share_token, mode, targets, created_by, created_at, expires_at
         FROM mn_meeting_shares
         WHERE meeting_id = $1
         ORDER BY created_at DESC`,
        [id],
      );
      return { shares: result.rows };
    });

    /** DELETE /meetings/:id/shares/:shareId — 撤销分享 */
    fastify.delete('/meetings/:id/shares/:shareId', { preHandler: authenticate }, async (request, reply) => {
      const { id, shareId } = request.params as { id: string; shareId: string };
      const result = await engine.deps.db.query(
        `DELETE FROM mn_meeting_shares WHERE id = $1::uuid AND meeting_id = $2 RETURNING id`,
        [shareId, id],
      );
      if (((result as any).rowCount ?? 0) === 0) return reply.code(404).send({ error: 'Share not found' });
      return { ok: true };
    });

    /** GET /shared/:token?view=A|B|C — 公开只读，无需 auth；凭 share_token 访问会议摘要
     *  - view 默认 A; 前端 SharedMeetingDetailShell 在切 a/b/c tab 时各自带 view 拉一次
     *  - 同时附带 health 数据 (quality/necessity/affect/tension)，让 C 视图情绪温度曲线
     *    在共享场景下也能渲染（不必另外 401 调 /meetings/:id/health）。
     */
    fastify.get('/shared/:token', async (request, reply) => {
      const { token } = request.params as { token: string };
      const q = request.query as { view?: string };
      const viewRaw = (q.view ?? 'A').toUpperCase();
      const view: 'A' | 'B' | 'C' = (viewRaw === 'B' || viewRaw === 'C') ? viewRaw : 'A';

      const shareRow = await engine.deps.db.query(
        `SELECT id, meeting_id, mode, targets, expires_at
         FROM mn_meeting_shares
         WHERE share_token = $1::uuid`,
        [token],
      ).catch(() => null);
      if (!shareRow || ((shareRow as any).rowCount ?? 0) === 0) return reply.code(404).send({ error: 'Not Found' });
      const share = shareRow.rows[0];
      if (share.expires_at && new Date(share.expires_at) < new Date()) {
        return reply.code(410).send({ error: 'Link expired' });
      }
      const detail = await engine.getMeetingDetail(share.meeting_id, view).catch(() => null);
      if (!detail) return reply.code(404).send({ error: 'Meeting not found' });

      // health: 复用 /meetings/:id/health 同款 4-query 聚合 + samples 短名归一化
      const db = engine.deps.db;
      const mid = share.meeting_id;
      let health: unknown = null;
      try {
        const [qR, nR, aR, tR] = await Promise.all([
          db.query(
            `SELECT meeting_id, overall, clarity, actionable, traceable, falsifiable, aligned, notes, computed_at
               FROM mn_decision_quality WHERE meeting_id = $1`, [mid]),
          db.query(
            `SELECT meeting_id, verdict, suggested_duration_min, reasons, computed_at
               FROM mn_meeting_necessity WHERE meeting_id = $1`, [mid]),
          db.query(
            `SELECT meeting_id, samples, tension_peaks, insight_points, computed_at
               FROM mn_affect_curve WHERE meeting_id = $1`, [mid]),
          db.query(
            `SELECT MAX(intensity)::float AS peak, COUNT(*)::int AS count
               FROM mn_tensions WHERE meeting_id = $1`, [mid]),
        ]);
        type RawSample = { t?: number; v?: number; i?: number; t_sec?: number; valence?: number; intensity?: number; tag?: string };
        const rawSamples: RawSample[] = Array.isArray(aR.rows[0]?.samples) ? (aR.rows[0].samples as RawSample[]) : [];
        const normSamples = rawSamples.map((s) => ({
          t:   Number(s.t ?? s.t_sec ?? 0) / (s.t !== undefined ? 1 : 60),
          v:   Number(s.v ?? s.valence ?? 0),
          i:   Number(s.i ?? s.intensity ?? 0),
          tag: typeof s.tag === 'string' ? s.tag : undefined,
        }));
        let affectPeak: { valence: number; intensity: number; tag?: string } | null = null;
        for (const s of normSamples) {
          if (!affectPeak || Math.abs(s.v) > Math.abs(affectPeak.valence)) {
            affectPeak = { valence: s.v, intensity: s.i, tag: s.tag };
          }
        }
        let quality: unknown = null;
        if (qR.rows[0]) {
          const row = qR.rows[0];
          const notes = (row.notes ?? {}) as Record<string, string>;
          const dimMeta = [
            { id: 'clarity', label: '清晰度' }, { id: 'actionable', label: '可执行' },
            { id: 'traceable', label: '可追溯' }, { id: 'falsifiable', label: '可证伪' },
            { id: 'aligned', label: '对齐度' },
          ] as const;
          quality = {
            overall: Number(row.overall ?? 0),
            dims: dimMeta.map(({ id: dimId, label }) => ({
              id: dimId, label,
              score: Number((row as Record<string, unknown>)[dimId] ?? 0),
              note: notes[dimId] ?? '',
            })),
            computedAt: row.computed_at,
          };
        }
        health = {
          quality,
          necessity: nR.rows[0] ? {
            verdict: nR.rows[0].verdict,
            suggestedDurationMin: nR.rows[0].suggested_duration_min,
            reasons: nR.rows[0].reasons ?? [],
            computedAt: nR.rows[0].computed_at,
          } : null,
          affect: aR.rows[0] ? {
            samples: normSamples,
            tensionPeaks: aR.rows[0].tension_peaks ?? null,
            insightPoints: aR.rows[0].insight_points ?? null,
            peak: affectPeak,
            computedAt: aR.rows[0].computed_at,
          } : null,
          tension: tR.rows[0] ? {
            peakIntensity: Number(tR.rows[0].peak ?? 0),
            count: Number(tR.rows[0].count ?? 0),
          } : { peakIntensity: 0, count: 0 },
        };
      } catch {/* 失败不阻塞 share 主体 */}

      // Attach runSource so shared viewers can see whether analysis has succeeded
      let sharedRunSource: { runId: string; state: string; mode: string } | null = null;
      try {
        const rsr = await engine.deps.db.query(
          `SELECT id::text AS id, state, COALESCE(metadata->>'mode', 'multi-axis') AS mode
             FROM mn_runs
            WHERE scope_kind = 'meeting' AND scope_id::text = $1
            ORDER BY COALESCE(started_at, created_at) DESC LIMIT 1`,
          [mid],
        );
        if (rsr.rows[0]) {
          const rr = rsr.rows[0];
          sharedRunSource = { runId: rr.id, state: rr.state, mode: rr.mode };
        }
      } catch {/* non-blocking */}

      // 共享场景下前端 VariantWorkbench 没有 :id 路由参数,无法调 /meetings/:id/tensions
      // 与 /meetings/:id/axes;这里直接把这两份数据塞回 meetingPayload,让无认证读端直接拿到。
      let sharedTensions: Array<Record<string, unknown>> = [];
      let sharedAxes: Record<string, unknown> | null = null;
      try {
        const tListR = await db.query(
          `SELECT id::text, tension_key, between_ids::text[], topic, intensity::float, summary,
                  COALESCE(NULLIF(moments, '[]'::jsonb), NULLIF(meta->'moments', 'null'::jsonb), '[]'::jsonb) AS moments,
                  computed_at
             FROM mn_tensions WHERE meeting_id = $1 ORDER BY intensity DESC`,
          [mid],
        );
        sharedTensions = tListR.rows;
      } catch {/* 不阻塞 */}
      try {
        sharedAxes = (await engine.getMeetingAxes(mid)) as Record<string, unknown>;
      } catch {/* 不阻塞 */}

      const meetingPayload = detail
        ? { ...(detail as object), runSource: sharedRunSource, tensions: sharedTensions, axes: sharedAxes }
        : null;
      return { share: { id: share.id, mode: share.mode, targets: share.targets }, meeting: meetingPayload, health };
    });

    /**
     * POST /shared/:token/import — 把分享的会议 fork 到当前用户工作区
     * v1: asset-only — 只复制 assets 行(白名单 metadata),不复制 axis 数据
     *     B 拿到副本后在自己 ws 重跑引擎重新生成所有 axis / scope / person
     * 幂等: 同 (shareId, target ws) 二次导入返回原副本 + alreadyImported=true
     */
    fastify.post('/shared/:token/import', { preHandler: authenticate }, async (request, reply) => {
      const { token } = request.params as { token: string };
      const wsId = requireWorkspaceId(request, reply);
      if (!wsId) return; // requireWorkspaceId 已写 403

      const userIdRaw = request.auth?.user?.id;
      const userId = typeof userIdRaw === 'string' && userIdRaw !== 'api-key' ? userIdRaw : null;

      // 限速:per user (退到 IP 若 api-key 无 user) 60/h
      const rateKey = userId ?? `ip:${request.ip ?? 'unknown'}`;
      const rl = importRateLimiter.tryConsume(rateKey);
      if (!rl.allowed) {
        return reply
          .code(429)
          .header('Retry-After', String(rl.retryAfterSec))
          .send({ error: 'Too Many Requests', message: 'Import rate limit exceeded; try again later', retryAfterSec: rl.retryAfterSec });
      }

      try {
        const result = await importSharedMeeting(
          {
            db: engine.deps.db,
            audit: (input) => writeAuditEvent({
              event: input.event as AuditEvent,
              userId: input.userId,
              request,
              metadata: input.metadata,
            }),
          },
          { shareToken: token, targetWorkspaceId: wsId, userId },
        );
        reply.code(result.alreadyImported ? 200 : 201);
        return result;
      } catch (err) {
        if (err instanceof ImportSharedMeetingError) {
          if (err.code === 'NOT_FOUND') return reply.code(404).send({ error: 'Not Found', message: err.message });
          if (err.code === 'EXPIRED') return reply.code(410).send({ error: 'Link expired', message: err.message });
          if (err.code === 'BAD_INPUT') return reply.code(400).send({ error: 'Bad Request', message: err.message });
        }
        request.log.error({ err, token, wsId }, 'shared import failed');
        return reply.code(500).send({ error: 'Internal Error' });
      }
    });

    // --------------------------------------------------------
    // Parse + axes read (PR3)
    // --------------------------------------------------------
    fastify.post('/ingest/parse', { preHandler: authenticate }, async (request, reply) => {
      const body = request.body as { assetId?: string };
      if (!body?.assetId) {
        reply.status(400);
        return { error: 'Bad Request', message: 'assetId is required' };
      }
      const result = await engine.parseMeeting(body.assetId);
      if (!result.ok) reply.status(result.reason === 'asset-not-found' ? 404 : 400);
      return result;
    });

    // 不重跑 LLM 直接基于现有 axes 数据重新合成 ANALYSIS（写入 assets.metadata.analysis）。
    // 用途：fix composeAnalysis 的 schema mapping bug 后无需 5 分钟跑完整 standard run，
    // 也用于 standard run 卡死后单独完成 view A 渲染层。manualOverride 守护仍生效。
    fastify.post('/meetings/:id/recompose-analysis', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) {
        reply.status(400);
        return { error: 'Bad Request', message: 'invalid meeting id' };
      }
      try {
        const { composeAnalysisFromAxes, persistAnalysisToAsset } =
          await import('./runs/composeAnalysis.js');
        const analysis = await composeAnalysisFromAxes(engine.deps.db, id);
        const wrote = await persistAnalysisToAsset(engine.deps.db, id, analysis);
        return {
          ok: true,
          status: wrote,  // 'written' | 'skipped-manual' | 'failed'
          summary: {
            decision: (analysis.summary?.decision ?? '').slice(0, 80),
            actionItems: analysis.summary?.actionItems?.length ?? 0,
            risks: analysis.summary?.risks?.length ?? 0,
            tension: analysis.tension.length,
            newCognition: analysis.newCognition.length,
            focusMap: analysis.focusMap.length,
            consensus: analysis.consensus.length,
            crossView: analysis.crossView.length,
          },
        };
      } catch (e) {
        request.log.warn({ id, err: e }, 'recompose-analysis failed');
        reply.status(500);
        return { ok: false, error: (e as Error).message };
      }
    });

    /**
     * GET /meetings/:id/grep?q=张总&limit=50
     *
     * 跨 mn_*.text 字段做全文搜索（含转写 mn_segments），返回所有命中行 + 所属 axis + 片段。
     * 用途：会议中被称呼但非发言人的角色（张总/刘总等）追踪——这些人没在 mn_people 表，
     * cross-axis 线索查不到他们；这个端点直接用关键词从原始文本里捞出所有相关 axis 行。
     *
     * 返回 schema:
     *   { items: [{ axis, table, id, kind?, snippet, person_id?, person_name? }] }
     * snippet 是 keyword 前后 ~80 字的上下文，已 trim 换行。
     */
    fastify.get('/meetings/:id/grep', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const q = (request.query as { q?: string; limit?: string }).q?.trim() ?? '';
      const limit = Math.min(200, parseInt((request.query as any).limit ?? '50', 10));
      if (!UUID_RE.test(id)) {
        reply.status(400);
        return { error: 'Bad Request', message: 'invalid meeting id' };
      }
      if (q.length < 1) {
        return { items: [], q };
      }

      const db = engine.deps.db;
      const items: Array<{
        axis: string; table: string; id: string; kind?: string;
        snippet: string; person_id?: string; person_name?: string;
      }> = [];

      // 通用 LIKE pattern；为防 ReDoS / SQL 注入，只用参数绑定 + ILIKE
      const pattern = `%${q}%`;

      const queries: Array<{
        axis: string; table: string; sql: string; mapper: (r: any) => any;
      }> = [
        {
          axis: 'people', table: 'mn_commitments',
          sql: `SELECT c.id, c.text, c.person_id, p.canonical_name AS pname
                  FROM mn_commitments c
                  LEFT JOIN mn_people p ON p.id = c.person_id
                 WHERE c.meeting_id = $1::uuid AND c.text ILIKE $2
                 LIMIT $3`,
          mapper: (r) => ({ kind: 'commitment', text: r.text, person_id: r.person_id, person_name: r.pname }),
        },
        {
          axis: 'projects', table: 'mn_decisions',
          sql: `SELECT d.id, d.title AS text, d.proposer_person_id AS person_id,
                       p.canonical_name AS pname
                  FROM mn_decisions d
                  LEFT JOIN mn_people p ON p.id = d.proposer_person_id
                 WHERE d.meeting_id = $1::uuid AND (d.title ILIKE $2 OR d.rationale ILIKE $2)
                 LIMIT $3`,
          mapper: (r) => ({ kind: 'decision', text: r.text, person_id: r.person_id, person_name: r.pname }),
        },
        {
          axis: 'projects', table: 'mn_assumptions',
          sql: `SELECT id, text FROM mn_assumptions
                 WHERE meeting_id = $1::uuid AND text ILIKE $2 LIMIT $3`,
          mapper: (r) => ({ kind: 'assumption', text: r.text }),
        },
        {
          axis: 'projects', table: 'mn_open_questions',
          sql: `SELECT id, text FROM mn_open_questions
                 WHERE (first_raised_meeting_id = $1::uuid OR last_raised_meeting_id = $1::uuid)
                   AND text ILIKE $2 LIMIT $3`,
          mapper: (r) => ({ kind: 'open_question', text: r.text }),
        },
        {
          axis: 'projects', table: 'mn_risks',
          sql: `SELECT id, text FROM mn_risks
                 WHERE text ILIKE $2
                   AND (scope_id IN (SELECT scope_id FROM mn_scope_members WHERE meeting_id = $1::uuid)
                        OR scope_id IS NULL)
                 LIMIT $3`,
          mapper: (r) => ({ kind: 'risk', text: r.text }),
        },
        {
          axis: 'knowledge', table: 'mn_judgments',
          sql: `SELECT id, text FROM mn_judgments
                 WHERE $1::uuid = ANY(linked_meeting_ids) AND text ILIKE $2 LIMIT $3`,
          mapper: (r) => ({ kind: 'judgment', text: r.text }),
        },
        {
          axis: 'knowledge', table: 'mn_cognitive_biases',
          sql: `SELECT b.id, b.where_excerpt AS text, b.by_person_id AS person_id,
                       p.canonical_name AS pname
                  FROM mn_cognitive_biases b
                  LEFT JOIN mn_people p ON p.id = b.by_person_id
                 WHERE b.meeting_id = $1::uuid AND b.where_excerpt ILIKE $2 LIMIT $3`,
          mapper: (r) => ({ kind: 'cognitive_bias', text: r.text, person_id: r.person_id, person_name: r.pname }),
        },
        {
          axis: 'tension', table: 'mn_tensions',
          sql: `SELECT id, topic AS text, summary FROM mn_tensions
                 WHERE meeting_id = $1::uuid AND (topic ILIKE $2 OR summary ILIKE $2 OR moments::text ILIKE $2)
                 LIMIT $3`,
          mapper: (r) => ({ kind: 'tension', text: r.text + (r.summary ? `：${r.summary}` : '') }),
        },
      ];

      for (const Q of queries) {
        try {
          const r = await db.query(Q.sql, [id, pattern, limit]);
          for (const row of r.rows) {
            const m = Q.mapper(row);
            const text = String(m.text ?? '');
            // 取 keyword 前后 ~80 字做 snippet（保留位置感）
            const idx = text.toLowerCase().indexOf(q.toLowerCase());
            const start = Math.max(0, idx - 40);
            const end = Math.min(text.length, idx + q.length + 80);
            const prefix = start > 0 ? '…' : '';
            const suffix = end < text.length ? '…' : '';
            const snippet = `${prefix}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`;
            items.push({
              axis: Q.axis,
              table: Q.table,
              id: String(row.id),
              kind: m.kind,
              snippet,
              person_id: m.person_id,
              person_name: m.person_name,
            });
            if (items.length >= limit) break;
          }
        } catch (e) {
          request.log.warn({ table: Q.table, err: e }, 'grep query failed');
        }
        if (items.length >= limit) break;
      }

      // 兜底：从 assets.metadata.parse_segments.segments 里 grep 原始转写文本
      // 这是 parseMeeting 写入的 1204 段原文，含 speaker / start / text
      // 当 axes 表都 0 命中时，让用户至少能看到原文里"张总/刘总"出现的段落
      if (items.length < limit) {
        try {
          const segRes = await db.query(
            `SELECT metadata->'parse_segments'->'segments' AS segs FROM assets WHERE id = $1`,
            [id],
          );
          const raw = segRes.rows[0]?.segs;
          const segs = Array.isArray(raw) ? raw : (typeof raw === 'string' ? JSON.parse(raw) : []);
          const lower = q.toLowerCase();
          let segIdx = 0;
          for (const s of segs) {
            const text = String((s as any)?.text ?? '');
            if (!text) continue;
            const lc = text.toLowerCase();
            if (!lc.includes(lower)) continue;
            const idx = lc.indexOf(lower);
            const start = Math.max(0, idx - 40);
            const end = Math.min(text.length, idx + q.length + 80);
            const prefix = start > 0 ? '…' : '';
            const suffix = end < text.length ? '…' : '';
            const snippet = `${prefix}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`;
            items.push({
              axis: 'transcript',
              table: 'metadata.parse_segments',
              id: `seg-${segIdx}`,
              kind: 'segment',
              snippet,
              person_name: typeof (s as any)?.speaker === 'string' ? (s as any).speaker : undefined,
            });
            segIdx++;
            if (items.length >= limit) break;
          }
        } catch (e) {
          request.log.warn({ id, err: e }, 'grep parse_segments fallback failed');
        }
      }

      return { items, q, totalLimit: limit };
    });

    fastify.get('/meetings/:id/axes', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) return emptyAxes(id);
      return engine.getMeetingAxes(id);
    });
    // Phase 15.1 · Speech metrics (#6 · 新路由 · 无破坏性)
    // 注：mn_speech_quality 实际 schema (002-people-axis.sql) 仅有 entropy_pct /
    // followed_up_count / quality_score / sample_quotes；qa_ratio / term_density 从未落库。
    // 前端如需这两个指标，应在 axes 计算阶段写入或扩 schema；这里返回 null 兜底，避免 500。
    fastify.get('/meetings/:id/speech-metrics', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) return { items: [] };
      const r = await engine.deps.db.query(
        `SELECT sq.person_id AS "personId",
                p.canonical_name AS "personName",
                p.role AS "personRole",
                sq.entropy_pct AS entropy,
                sq.followed_up_count AS "followedUp",
                NULL::numeric AS "qaRatio",
                NULL::numeric AS "termDensity",
                sq.quality_score AS "qualityScore"
           FROM mn_speech_quality sq
           LEFT JOIN mn_people p ON p.id = sq.person_id
          WHERE sq.meeting_id = $1
          ORDER BY sq.quality_score DESC NULLS LAST`,
        [id],
      );
      return { items: r.rows };
    });


    fastify.get('/meetings/:id/detail', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const q = request.query as { view?: string; source?: string };
      const view = q.view === 'B' || q.view === 'C' ? q.view : 'A';
      // ?source=axes 强制 axes-driven（绕过 storedAnalysis fast-path）；调试 / 对比新生成质量用
      const forceAxes = q.source === 'axes';
      // 非 UUID（demo meeting id）直接返回 null · 让前端 fallback mock
      if (!UUID_RE.test(id)) return { analysis: null };
      try {
        const base = await engine.getMeetingDetail(id, view as 'A' | 'B' | 'C', { forceAxes });
        let payload: Record<string, unknown> = base;
        if (view === 'C') {
          // Phase 15.15 · C view: append consensus (C.2) + focusMap (C.3)
          const db = engine.deps.db;
          const [cRows, fRows] = await Promise.all([
            db.query(
              `SELECT ci.id, ci.kind, ci.item_text AS text, ci.supported_by,
                      COALESCE(
                        json_agg(
                          json_build_object('stance', s.stance, 'reason', s.reason, 'by', s.by_ids)
                          ORDER BY s.seq
                        ) FILTER (WHERE s.id IS NOT NULL),
                        '[]'::json
                      ) AS sides
                 FROM mn_consensus_items ci
                 LEFT JOIN mn_consensus_sides s ON s.item_id = ci.id
                WHERE ci.meeting_id = $1
                GROUP BY ci.id
                ORDER BY ci.seq`,
              [id],
            ),
            db.query(
              `SELECT person_id AS who, themes, returns_to AS "returnsTo"
                 FROM mn_focus_map
                WHERE meeting_id = $1`,
              [id],
            ),
          ]);
          let consensus: any[] = cRows.rows;
          let focusMap: any[] = fRows.rows;

          // 兜底：mn_consensus_items / mn_focus_map 没 axis computer 写入时表永远是空。
          // 读 assets.metadata.analysis（composeAnalysis 已用 mn_assumptions+mn_open_questions
          // 拼出了 consensus，用 mn_speech_quality 拼出了 focusMap），作为 view C 的兜底来源。
          if (consensus.length === 0 || focusMap.length === 0) {
            try {
              const ar = await db.query(
                `SELECT metadata->>'analysis' AS analysis_raw FROM assets WHERE id = $1`,
                [id],
              );
              const raw = ar.rows[0]?.analysis_raw;
              const analysis = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
              if (consensus.length === 0 && Array.isArray(analysis?.consensus)) {
                consensus = analysis.consensus;
              }
              if (focusMap.length === 0 && Array.isArray(analysis?.focusMap)) {
                focusMap = analysis.focusMap;
              }
            } catch (e) {
              request.log.warn({ id, err: e }, 'view-C metadata.analysis fallback failed');
            }
          }

          payload = { ...base, consensus, focusMap };
        }

        // 专家栈 (view B 用):从该 meeting 最新 succeeded run 的 metadata.expertRoles 取 ID,
        // JOIN expert_profiles 拿名字 / 领域 / display_metadata 拼成前端能渲染的卡片数据。
        // 之前前端这块写死 "未透传该数据,留待后续接入" — 这里把它接上。
        try {
          const db = engine.deps.db;
          // 优先取 axis='all' 的 succeeded run（含完整 expertRoles 三角色），
          // 没有时退到任意 succeeded run（避免 axis='tension' 只返回 knowledge 角色）
          const runRes = await db.query(
            `SELECT metadata FROM mn_runs
              WHERE scope_kind = 'meeting' AND scope_id::text = $1 AND state = 'succeeded'
              ORDER BY (axis = 'all') DESC, finished_at DESC NULLS LAST LIMIT 1`,
            [id],
          );
          const meta = runRes.rows[0]?.metadata ?? {};
          // 不兜底：没跑过 run / run 里没 expertRoles → experts 留空，前端显示"未跑过"提示
          const expertRoles = meta?.expertRoles ?? null;
          let experts: any[] = [];
          if (expertRoles && typeof expertRoles === 'object') {
            const ids = Array.from(new Set([
              ...(expertRoles.people ?? []),
              ...(expertRoles.projects ?? []),
              ...(expertRoles.knowledge ?? []),
            ].filter((x: unknown) => typeof x === 'string' && x.length > 0)));
            if (ids.length > 0) {
              const er = await db.query(
                `SELECT expert_id, name, domain, display_metadata, signature_phrases
                   FROM expert_profiles
                  WHERE expert_id = ANY($1::text[]) AND is_active = true`,
                [ids],
              );
              const profileById = new Map<string, any>();
              for (const row of er.rows) profileById.set(String(row.expert_id), row);
              const roleLabel: Record<string, string> = {
                people: '人事/团队', projects: '项目/决策', knowledge: '知识/认知/张力',
              };
              for (const role of ['people', 'projects', 'knowledge'] as const) {
                for (const eid of (expertRoles[role] ?? [])) {
                  const p = profileById.get(String(eid));
                  if (!p) continue;
                  const dm = (typeof p.display_metadata === 'string'
                    ? (() => { try { return JSON.parse(p.display_metadata); } catch { return {}; } })()
                    : (p.display_metadata ?? {})) as Record<string, any>;
                  const profile = (dm.profile ?? {}) as Record<string, any>;
                  const philosophy = (dm.philosophy ?? {}) as Record<string, any>;
                  experts.push({
                    id: p.expert_id,
                    name: p.name,
                    role,
                    roleLabel: roleLabel[role],
                    field: dm.domainName ?? (Array.isArray(p.domain) ? p.domain[0] : p.domain) ?? '',
                    style: profile.personality ?? profile.title ?? '',
                    mentalModels: Array.isArray(philosophy.core) ? philosophy.core.slice(0, 4) : [],
                    signaturePhrases: Array.isArray(p.signature_phrases) ? p.signature_phrases.slice(0, 3) : [],
                    match: 1.0,
                  });
                }
              }
            }
          }
          payload = { ...payload, experts, expertRoles };
        } catch (e) {
          request.log.warn({ id, err: e }, 'detail experts join failed');
          payload = { ...payload, experts: [], expertRoles: null };
        }

        // claude-cli 模式标记：从 assets.metadata.claudeSession 取 sessionId/lastResumedAt/runCount
        // 前端 MeetingDetailShell 顶栏据此显示「By Claude CLI」chip
        try {
          const sr = await engine.deps.db.query(
            `SELECT metadata->'claudeSession' AS claude_session FROM assets WHERE id = $1`,
            [id],
          );
          const cs = sr.rows[0]?.claude_session ?? null;
          payload = { ...payload, claudeSession: cs };
        } catch (e) {
          request.log.warn({ id, err: e }, 'detail claudeSession lookup failed');
          payload = { ...payload, claudeSession: null };
        }

        // 最近一次 meeting run 来源（mode + model）：
        // 供 /meeting/:id/b 顶栏展示模式标签，并在 hover 中显示模型名。
        // staged 也是一等公民：不归一成 multi-axis，避免徽章与实际生成者不符。
        try {
          const rr = await engine.deps.db.query(
            `SELECT id::text AS id, state,
                    COALESCE(metadata->>'mode', 'multi-axis') AS mode,
                    metadata->>'llmCalls' AS llm_calls,
                    metadata->>'inputTokens' AS input_tokens,
                    metadata->>'outputTokens' AS output_tokens
               FROM mn_runs
              WHERE scope_kind = 'meeting'
                AND scope_id::text = $1
              ORDER BY COALESCE(started_at, created_at) DESC
              LIMIT 1`,
            [id],
          );
          const row = rr.rows[0];
          if (!row) {
            payload = { ...payload, runSource: null };
          } else {
            const rawMode = String(row.mode || 'multi-axis');
            const mode: RunMode = parseRunMode(rawMode);
            payload = {
              ...payload,
              runSource: {
                runId: row.id,
                state: row.state,
                mode,
                modelName: getMeetingRunModelHint(mode),
                llmCalls: Number(row.llm_calls) > 0 ? Number(row.llm_calls) : undefined,
                inputTokens: Number(row.input_tokens) > 0 ? Number(row.input_tokens) : undefined,
                outputTokens: Number(row.output_tokens) > 0 ? Number(row.output_tokens) : undefined,
              },
            };
          }
        } catch (e) {
          request.log.warn({ id, err: e }, 'detail runSource lookup failed');
          payload = { ...payload, runSource: null };
        }

        // 包一层 { analysis } 让 VariantEditorial/Workbench/Threads 的
        // `data?.analysis` 探针生效；具体字段（summary/tension/...）按
        // 前端 ANALYSIS 形态映射，缺失字段在前端 fallback 到 mock
        return { analysis: payload };
      } catch (e) {
        request.log.warn({ id, view, err: e }, 'getMeetingDetail failed → fallback');
        // 失败时也返 null analysis · 让前端走 mock，避免 500 让用户看不到任何内容
        return { analysis: null };
      }
    });

    fastify.post('/compute/axis', { preHandler: authenticate }, async (request, reply) => {
      const body = request.body as any;
      if (!body?.axis) { reply.status(400); return { error: 'Bad Request', message: 'axis is required' }; }

      // mode：默认 'multi-axis'（同步小调用，撞 RPM 限流）；
      // 'claude-cli' / 'api-oneshot' 走 enqueueRun 异步路径，单次大调用产出全 16 轴 JSON。
      // 注：claude-cli/api-oneshot 模式不接受 axis 子集请求 —— 它们的 prompt template
      // 输出整套 schema，调用方 axis/subDims 入参在 mn_runs 上记录但实际产出包含其他轴。
      const rawMode = typeof body.mode === 'string' ? body.mode : null;
      const mode: RunMode = parseRunMode(rawMode);

      if (mode !== 'multi-axis') {
        // 异步入队：必须有 scope（claude-cli 跑全 meeting 上下文，scope=meeting 时拿单场，
        // scope=project/client/topic/library 走 collectMeetingsInScope 的展开路径但
        // claude-cli mode 在 runEngine.execute 里只用第一场 meeting 跑——目前不支持
        // 项目级 claude-cli 一锅端）
        const scope = body.scope ?? (body.meetingId ? { kind: 'meeting', id: body.meetingId } : null);
        if (!scope) {
          reply.status(400);
          return { error: 'Bad Request', message: 'scope or meetingId required for mode=' + mode };
        }
        const r = await engine.enqueueRun({
          scope,
          axis: body.axis,
          subDims: body.subDims,
          mode,
          provider: typeof body.provider === 'string' ? body.provider : undefined,
          model: typeof body.model === 'string' ? body.model : undefined,
          triggeredBy: 'manual',
        });
        if (!r.ok) {
          reply.status(409);
          return { error: 'Conflict', message: r.reason ?? 'enqueue failed' };
        }
        return { ok: true, async: true, runId: r.runId, mode };
      }

      return engine.computeAxis({
        meetingId: body.meetingId,
        scope: body.scope,
        axis: body.axis,
        subDims: body.subDims,
        replaceExisting: body.replaceExisting,
      });
    });

    // 暴露 axis_recompute 配置给前端——AxisRegeneratePanel 读它来渲染 mode 选择项
    fastify.get('/config/axis-recompute', async () => {
      try {
        const path = resolve(process.cwd(), 'config/run-routing.json');
        const j = JSON.parse(readFileSync(path, 'utf8')) as { axis_recompute?: unknown };
        const cfg = (j.axis_recompute && typeof j.axis_recompute === 'object')
          ? j.axis_recompute as Record<string, unknown>
          : {};
        return {
          default_mode: typeof cfg.default_mode === 'string' ? cfg.default_mode : 'multi-axis',
          modes: Array.isArray(cfg.modes) ? cfg.modes : RUN_MODES,
          presets: (cfg.presets && typeof cfg.presets === 'object') ? cfg.presets : {},
        };
      } catch {
        return {
          default_mode: 'multi-axis',
          modes: RUN_MODES,
          presets: {},
        };
      }
    });

    // --------------------------------------------------------
    // Scopes CRUD (PR4)
    // --------------------------------------------------------
    fastify.get('/scopes', { preHandler: authenticate }, async (request) => {
      const q = request.query as { kind?: string; status?: string; dirty?: string };
      const dirtyParam = typeof q.dirty === 'string'
        ? (q.dirty === 'true' ? true : q.dirty === 'false' ? false : undefined)
        : undefined;
      try {
        return {
          items: await engine.scopes.list({
            kind: q.kind as any,
            status: q.status as any,
            dirty: dirtyParam,
            workspaceId: currentWorkspaceId(request) ?? undefined,
          }),
        };
      } catch (error) {
        if (isConnectionError(error)) {
          request.log.warn({ err: error }, 'scopes list degraded: database unavailable');
          return { items: [] };
        }
        throw error;
      }
    });

    fastify.get('/scopes/:id', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const scope = await engine.scopes.getById(id);
      if (!scope) { reply.status(404); return { error: 'Not Found' }; }
      return scope;
    });

    fastify.post('/scopes', { preHandler: authenticate }, async (request, reply) => {
      const body = request.body as any;
      if (!body?.kind || !body?.slug || !body?.name) {
        reply.status(400);
        return { error: 'Bad Request', message: 'kind, slug, name are required' };
      }
      try {
        const created = await engine.scopes.create({
          kind: body.kind,
          slug: body.slug,
          name: body.name,
          status: body.status,
          stewardPersonIds: body.stewardPersonIds,
          description: body.description,
          metadata: body.metadata,
          workspaceId: currentWorkspaceId(request) ?? undefined,
          // 二级项目支持：parent_scope_id 必须 = 同 kind 的现有 scope id
          parentScopeId: typeof body.parentScopeId === 'string' && body.parentScopeId
            ? body.parentScopeId
            : null,
        });
        reply.status(201);
        return created;
      } catch (e: any) {
        // scope service 抛"parent scope kind mismatch"等业务校验错误
        if (/parent scope/.test(e?.message ?? '')) {
          reply.status(400);
          return { error: 'Bad Request', message: e.message };
        }
        throw e;
      }
    });

    fastify.put('/scopes/:id', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = request.body as any;
      const updated = await engine.scopes.update(id, {
        name: body.name,
        status: body.status,
        stewardPersonIds: body.stewardPersonIds,
        description: body.description,
        metadata: body.metadata,
      });
      if (!updated) { reply.status(404); return { error: 'Not Found' }; }
      return updated;
    });

    fastify.delete('/scopes/:id', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const ok = await engine.scopes.delete(id);
      if (!ok) { reply.status(404); return { error: 'Not Found' }; }
      return { success: true };
    });

    // Scope membership
    fastify.post('/scopes/:id/bindings', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = request.body as { meetingId?: string; reason?: string };
      if (!body?.meetingId) {
        reply.status(400);
        return { error: 'Bad Request', message: 'meetingId is required' };
      }
      await engine.scopes.bindMeeting(id, body.meetingId, { reason: body.reason });
      return { success: true };
    });

    fastify.delete('/scopes/:id/bindings/:meetingId', { preHandler: authenticate }, async (request, reply) => {
      const { id, meetingId } = request.params as { id: string; meetingId: string };
      const ok = await engine.scopes.unbindMeeting(id, meetingId);
      if (!ok) { reply.status(404); return { error: 'Not Found' }; }
      return { success: true };
    });

    fastify.get('/scopes/:id/meetings', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      const meetingIds = await engine.scopes.listMeetings(id);
      if (meetingIds.length === 0) return { meetingIds, items: [] };
      const r = await engine.deps.db.query(
        `SELECT a.id::text AS id,
                COALESCE(a.title, a.metadata->>'title', 'Untitled') AS title,
                a.metadata->>'meeting_kind' AS meeting_kind,
                COALESCE(a.metadata->>'occurred_at', a.metadata->'analysis'->>'date') AS occurred_at,
                a.created_at,
                COALESCE((a.metadata->>'archived')::boolean, false) AS archived
           FROM assets a
          WHERE a.id::text = ANY($1::text[])
          ORDER BY COALESCE(a.metadata->>'occurred_at', a.metadata->'analysis'->>'date', a.created_at::text) DESC`,
        [meetingIds],
      );
      return { meetingIds, items: r.rows };
    });

    /**
     * GET /meetings/:id/scope-bindings
     * 该会议被绑到了哪些 scope（project/client/topic/library）。
     * Participants 手动合并到项目人物的 UI 用：拿到本会议所属的 project scope
     * 后再调 GET /scopes/:scopeId/people 取候选合并目标。
     */
    fastify.get('/meetings/:id/scope-bindings', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) return { items: [] };
      const r = await engine.deps.db.query(
        `SELECT s.id::text AS "scopeId", s.kind, s.name, s.slug, sm.bound_at
           FROM mn_scope_members sm
           JOIN mn_scopes s ON s.id::text = sm.scope_id::text
          WHERE sm.meeting_id::text = $1
          ORDER BY sm.bound_at DESC`,
        [id],
      );
      return { items: r.rows };
    });

    /**
     * GET /scopes/:id/role-trajectory
     *   返回 scope 下每人按时间排序的角色演化点。供 AxisPeople · 角色画像演化 tab 渲染
     *   多场会议的"漂移"——和 mock 的 `roleTrajectory: [{role, m: 'YYYY-MM'}, ...]` 同形。
     */
    fastify.get('/scopes/:id/role-trajectory', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      const uuid = await resolveScopeUuid(engine.deps.db, id);
      if (!uuid) return { items: [] };
      const r = await engine.deps.db.query(
        `WITH meets AS (
           SELECT meeting_id::uuid AS mid FROM mn_scope_members WHERE scope_id = $1
         ),
         pts AS (
           SELECT t.person_id, t.meeting_id, t.role_label, t.confidence,
                  COALESCE(a.metadata->>'occurred_at', a.metadata->'analysis'->>'date', t.detected_at::text) AS occurred_at,
                  COALESCE(a.title, a.metadata->>'title', '会议') AS meeting_title
             FROM mn_role_trajectory_points t
             JOIN assets a ON a.id = t.meeting_id::text
            WHERE t.meeting_id IN (SELECT mid FROM meets)
         )
         SELECT p.id          AS person_id,
                p.canonical_name,
                p.role,
                p.org,
                COALESCE(
                  jsonb_agg(jsonb_build_object(
                    'meeting_id',    pts.meeting_id,
                    'meeting_title', pts.meeting_title,
                    'occurred_at',   pts.occurred_at,
                    'role_label',    pts.role_label,
                    'confidence',    pts.confidence
                  ) ORDER BY pts.occurred_at) FILTER (WHERE pts.person_id IS NOT NULL),
                  '[]'::jsonb
                ) AS points
           FROM mn_people p
           JOIN pts ON pts.person_id = p.id
          GROUP BY p.id, p.canonical_name, p.role, p.org
          ORDER BY p.canonical_name`,
        [uuid],
      );
      return { items: r.rows };
    });

    // ============================================================
    // F11 · 人物管理 · 改名 + alias 历史映射
    // ============================================================

    /** GET /scopes/:id/people · 列出该 scope 下所有出现过的人物（按相关 mn_* 反查） */
    fastify.get('/scopes/:id/people', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      const uuid = await resolveScopeUuid(engine.deps.db, id);
      if (!uuid) return { items: [] };
      // 通过 mn_scope_members 找会议，再回看 mn_commitments / mn_speech_quality /
      // mn_role_trajectory_points 涉及的 person_id 全集
      const r = await engine.deps.db.query(
        `WITH meets AS (
           SELECT meeting_id::uuid AS mid FROM mn_scope_members WHERE scope_id = $1
         ),
         pids AS (
           SELECT person_id FROM mn_commitments WHERE meeting_id IN (SELECT mid FROM meets)
           UNION
           SELECT person_id FROM mn_speech_quality WHERE meeting_id IN (SELECT mid FROM meets)
           UNION
           SELECT person_id FROM mn_role_trajectory_points WHERE meeting_id IN (SELECT mid FROM meets)
           UNION
           SELECT person_id FROM mn_silence_signals WHERE meeting_id IN (SELECT mid FROM meets)
         )
         SELECT p.id, p.canonical_name, p.aliases, p.role, p.org, p.created_at, p.updated_at,
                (SELECT COUNT(*)::int FROM mn_commitments WHERE person_id = p.id
                  AND meeting_id IN (SELECT mid FROM meets)) AS commitment_count
           FROM mn_people p
          WHERE p.id IN (SELECT person_id FROM pids WHERE person_id IS NOT NULL)
          ORDER BY p.canonical_name`,
        [uuid],
      );
      return { items: r.rows };
    });

    /** GET /people/:id · 单人详情（含 aliases） */
    /** GET /people · 全局人物花名册（跨 workspace，读 mn_people）；?q= 名字/别名模糊，?limit= */
    fastify.get('/people', { preHandler: authenticate }, async (request) => {
      const q = request.query as { q?: string; limit?: string; offset?: string; kind?: string; includeJunk?: string };
      return await listPeopleRoster(engine.deps.db, {
        q: q.q,
        limit: q.limit ? parseInt(q.limit, 10) : undefined,
        offset: q.offset ? parseInt(q.offset, 10) : undefined,
        kind: q.kind,
        includeJunk: q.includeJunk === 'true' || q.includeJunk === '1',
      });
    });

    /**
     * POST /people · 新建人物(全局花名册里没有时)。复用 ensurePersonByName(幂等、按名去重、
     * 桥接 content_entities);并标 person_kind='person'(视为已审核真人)。
     * Body: { canonicalName, meetingId?, role?, org? }
     */
    fastify.post('/people', { preHandler: authenticate }, async (request, reply) => {
      const body = (request.body ?? {}) as { canonicalName?: string; meetingId?: string; role?: string; org?: string };
      const name = (body.canonicalName ?? '').trim();
      if (!name) { reply.status(400); return { error: 'Bad Request', code: 'NAME_REQUIRED', message: 'canonicalName 必填' }; }
      // 全局幂等：已存在同名(跨 workspace,ensurePersonByName 按 ws 查重会漏→INSERT 撞全局 UNIQUE)
      // → 直接复用现有行并标已审核，绝不重复 INSERT。
      const existing = await engine.deps.db.query(
        `SELECT id FROM mn_people WHERE canonical_name = $1
          ORDER BY (metadata->>'person_kind' = 'person') DESC NULLS LAST, created_at ASC LIMIT 1`,
        [name],
      );
      let id: string | null;
      if (existing.rows.length > 0) {
        id = existing.rows[0].id as string;
      } else {
        id = await ensurePersonByName(engine.deps, name, body.role, body.org, body.meetingId);
      }
      if (!id) { reply.status(422); return { error: 'Unprocessable Entity', code: 'NOT_A_PERSON', message: '该名字被判为非人物(章节/元数据等)，未创建' }; }
      await engine.deps.db.query(
        `UPDATE mn_people SET metadata = COALESCE(metadata, '{}'::jsonb) || '{"person_kind":"person"}'::jsonb, updated_at = NOW() WHERE id = $1`,
        [id],
      );
      const r = await engine.deps.db.query(`SELECT id, canonical_name, aliases FROM mn_people WHERE id = $1`, [id]);
      return { ok: true, person: r.rows[0] };
    });

    /** GET /people/:id/meetings · 该人物出现过的会议（场次名 + 链接用 id）*/
    fastify.get('/people/:id/meetings', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
      const meetings = await getPersonMeetings(engine.deps.db, id);
      // 会议里给该人的角色参考语言(role_label 去重),供合并判同参考
      const rl = await engine.deps.db.query(
        `SELECT DISTINCT role_label FROM mn_role_trajectory_points
          WHERE person_id = $1 AND role_label IS NOT NULL AND btrim(role_label) <> '' LIMIT 30`,
        [id],
      );
      return { meetings, roleLabels: rl.rows.map((r: any) => String(r.role_label)) };
    });

    /** 本场标签仅在人工确认后才绑定花名册；候选命中始终只是建议。 */
    fastify.get('/meetings/:id/participants-review', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      return { items: await listMeetingParticipantReview(engine.deps, id) };
    });

    /**
     * POST /meetings/:id/participants/bind
     * Body: { participantId, targetPersonId }
     * participantName 暂时兼容旧版客户端；服务端只会把它解析为本场 participantId。
     */
    fastify.post('/meetings/:id/participants/bind', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as { participantId?: string; participantName?: string; targetPersonId?: string };
      const targetPersonId = body.targetPersonId;
      if (!targetPersonId || !UUID_RE.test(targetPersonId)) {
        reply.status(400);
        return { error: 'Bad Request', code: 'INVALID_INPUT', message: 'targetPersonId(UUID) 必填' };
      }

      let participantId = body.participantId;
      if (!participantId && body.participantName?.trim()) {
        const lookup = await engine.deps.db.query(
          `SELECT id::text AS id
             FROM mn_meeting_participants
            WHERE meeting_id = $1
              AND normalized_label = btrim(regexp_replace(regexp_replace($2, '[（(][^）)]*[)）]', '', 'g'), '\\s+', ' ', 'g'))
            LIMIT 1`,
          [id, body.participantName.trim()],
        );
        participantId = lookup.rows[0]?.id;
      }
      if (!participantId || !UUID_RE.test(participantId)) {
        reply.status(400);
        return { error: 'Bad Request', code: 'PARTICIPANT_ID_REQUIRED', message: 'participantId 必填；旧客户端须传入可识别的 participantName' };
      }

      try {
        const result = await confirmMeetingParticipantBinding(engine.deps, id, participantId, targetPersonId);
        return { ok: true, ...result };
      } catch (error: any) {
        const code = error?.code ?? 'PARTICIPANT_BIND_FAILED';
        const status = code === 'PARTICIPANT_OR_PERSON_NOT_FOUND' ? 404 : 400;
        reply.status(status);
        return { error: status === 404 ? 'Not Found' : 'Bad Request', code, message: error?.message ?? 'participant binding failed' };
      }
    });

    fastify.get('/people/:id', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
      const r = await engine.deps.db.query(
        `SELECT id, canonical_name, aliases, role, org, metadata, created_at, updated_at
           FROM mn_people WHERE id = $1`,
        [id],
      );
      if (r.rows.length === 0) { reply.status(404); return { error: 'Not Found' }; }
      return r.rows[0];
    });

    /** GET /people/:id/commitments · 列该人物所有承诺 (供 CEO PersonDrawer 用) */
    fastify.get('/people/:id/commitments', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
      const q = (request.query ?? {}) as { state?: string; limit?: string };
      const limit = Math.max(1, Math.min(Number(q.limit ?? 30), 100));
      const where: string[] = ['person_id = $1'];
      const params: any[] = [id];
      if (q.state) {
        params.push(q.state);
        where.push(`state = $${params.length}`);
      }
      const r = await engine.deps.db.query(
        `SELECT id::text, person_id::text, meeting_id::text, scope_id::text,
                text, due_at, state, progress, source_turn, created_at
           FROM mn_commitments
          WHERE ${where.join(' AND ')}
          ORDER BY due_at NULLS LAST, created_at DESC
          LIMIT ${limit}`,
        params,
      );
      return { items: r.rows };
    });

    /** GET /people/:id/speech-summary · 该人物近 N 周的发言质量 / 沉默信号汇总 */
    fastify.get('/people/:id/speech-summary', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
      const speech = await engine.deps.db.query(
        `SELECT AVG(entropy_pct)::numeric(5,2) AS avg_entropy,
                SUM(followed_up_count)::int AS total_followed_up,
                COUNT(*)::int AS meeting_count
           FROM mn_speech_quality
          WHERE person_id = $1
            AND created_at > NOW() - INTERVAL '90 days'`,
        [id],
      ).catch(() => ({ rows: [{ avg_entropy: null, total_followed_up: 0, meeting_count: 0 }] }));
      const silence = await engine.deps.db.query(
        `SELECT
            SUM(CASE WHEN state = 'spoke' THEN 1 ELSE 0 END)::int AS spoke,
            SUM(CASE WHEN state = 'normal_silence' THEN 1 ELSE 0 END)::int AS normal_silence,
            SUM(CASE WHEN state = 'abnormal_silence' THEN 1 ELSE 0 END)::int AS abnormal_silence,
            SUM(CASE WHEN state = 'absent' THEN 1 ELSE 0 END)::int AS absent
           FROM mn_silence_signals
          WHERE person_id = $1
            AND created_at > NOW() - INTERVAL '90 days'`,
        [id],
      ).catch(() => ({ rows: [{ spoke: 0, normal_silence: 0, abnormal_silence: 0, absent: 0 }] }));
      return {
        speech: speech.rows[0] ?? null,
        silence: silence.rows[0] ?? null,
      };
    });

    /**
     * R4 · 改动一（人物轴 7th tab "盲区档案"）：聚合 cognitive_biases + 自认矛盾
     * - cognitive_biases：mn_cognitive_biases WHERE by_person_id = :id（认知偏差）
     * - 自认矛盾：mn_belief_drift_series 同 person 同 topic 上 points 出现 +→- 翻转的轨迹
     */
    fastify.get('/people/:id/blind-spots', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
      const db = engine.deps.db;
      const [biasesR, driftR] = await Promise.all([
        db.query(
          `SELECT b.id, b.bias_type, b.where_excerpt, b.severity, b.mitigated, b.mitigation_strategy,
                  b.created_at, b.meeting_id
             FROM mn_cognitive_biases b
            WHERE b.by_person_id = $1
            ORDER BY CASE b.severity WHEN 'high' THEN 3 WHEN 'med' THEN 2 ELSE 1 END DESC,
                     b.created_at DESC
            LIMIT 50`,
          [id],
        ).catch(() => ({ rows: [] })),
        db.query(
          `SELECT id, topic_id, points, updated_at
             FROM mn_belief_drift_series
            WHERE person_id = $1
            ORDER BY updated_at DESC NULLS LAST
            LIMIT 30`,
          [id],
        ).catch(() => ({ rows: [] })),
      ]);
      // 自认矛盾派生：points 数组里有 v 翻号（>=0.3 → <=-0.3 或反向）的 series
      const flips: Array<{ id: string; topic_id: string; from: number; to: number; updated_at: string }> = [];
      for (const row of driftR.rows) {
        const points = Array.isArray(row.points) ? (row.points as Array<{ v?: number; value?: number }>) : [];
        for (let i = 1; i < points.length; i++) {
          const a = Number(points[i - 1].v ?? points[i - 1].value ?? 0);
          const b = Number(points[i].v ?? points[i].value ?? 0);
          if (Math.sign(a) !== Math.sign(b) && Math.abs(a) >= 0.3 && Math.abs(b) >= 0.3) {
            flips.push({ id: row.id, topic_id: row.topic_id, from: a, to: b, updated_at: row.updated_at });
            break;
          }
        }
      }
      return {
        biases: biasesR.rows,
        selfContradictions: flips,
      };
    });

    /**
     * GET /people/:id/llm-profile
     *   读取上次"保存到人物 metadata"时持久化在 mn_people.metadata.llm_profile 的画像。
     *   没有 scopeId —— 持久化是按人物维度，不区分 scope。
     *   返回 { cached: true, content, model, generatedAt, sources } 或 { cached: false }。
     */
    fastify.get('/people/:id/llm-profile', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
      const db = engine.deps.db;
      const r = await db.query(
        `SELECT canonical_name, metadata->'llm_profile' AS profile
           FROM mn_people WHERE id = $1`,
        [id],
      );
      if (r.rows.length === 0) { reply.status(404); return { error: 'Not Found' }; }
      const profile = r.rows[0].profile;
      if (!profile || typeof profile !== 'object' || !profile.content) {
        return { cached: false };
      }

      // 缓存陈旧度：自 generatedAt 之后该人物出现在多少场新会议（4 张轴表 union 去重）
      let meetingsSinceCache: number | null = null;
      const generatedAt: string | null = profile.generatedAt ?? null;
      if (generatedAt) {
        try {
          const sc = await db.query(
            `SELECT COUNT(DISTINCT meeting_id)::int AS c FROM (
               SELECT meeting_id FROM mn_speech_quality        WHERE person_id = $1 AND created_at > $2::timestamptz
               UNION
               SELECT meeting_id FROM mn_commitments           WHERE person_id = $1 AND created_at > $2::timestamptz
               UNION
               SELECT meeting_id FROM mn_role_trajectory_points WHERE person_id = $1 AND COALESCE(occurred_at, created_at) > $2::timestamptz
               UNION
               SELECT meeting_id FROM mn_silence_signals       WHERE person_id = $1 AND created_at > $2::timestamptz
             ) u`,
            [id, generatedAt],
          );
          meetingsSinceCache = sc.rows[0]?.c ?? 0;
        } catch (e) {
          request.log.warn({ err: e, personId: id }, 'meetingsSinceCache count failed (non-fatal)');
        }
      }

      return {
        cached: true,
        personName: r.rows[0].canonical_name,
        content: profile.content,
        model: profile.model ?? null,
        generatedAt,
        sources: profile.sources ?? null,
        meetingsSinceCache,
      };
    });

    /**
     * POST /people/:id/llm-profile?scopeId=...
     *   汇集该人物在历史会议中的全部"轨迹原料"（承诺 / 发言质量 / 角色 / 沉默信号 +
     *   原文转写中以本人为说话人的段落），喂给 LLM 生成一份人物画像 markdown。
     *   AxisPeople · manage tab 的"AI 画像"按钮调用。
     *
     *   ?scopeId 可选：只用该 scope 下的会议作为原料（默认全库）。
     *   body.persist=true 时把结果写到 mn_people.metadata.llm_profile，下次直接读。
     */
    fastify.post('/people/:id/llm-profile', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
      const q = (request.query ?? {}) as { scopeId?: string };
      const body = (request.body ?? {}) as { persist?: boolean };
      const db = engine.deps.db;

      // 1) 取人物基本信息
      const pr = await db.query(
        `SELECT id, canonical_name, aliases, role, org, metadata
           FROM mn_people WHERE id = $1`,
        [id],
      );
      if (pr.rows.length === 0) { reply.status(404); return { error: 'Not Found' }; }
      const person = pr.rows[0];
      const aliases: string[] = Array.isArray(person.aliases) ? person.aliases : [];

      // 2) 解析 scope 限定（可选）
      let scopeUuid: string | null = null;
      if (q.scopeId) {
        scopeUuid = await resolveScopeUuid(db, q.scopeId);
        if (!scopeUuid) { reply.status(404); return { error: 'scope not found' }; }
      }

      // 3) 收集本人参与过的 meetingIds（4 张表 union），可选与 scope 求交
      const meetingsRes = await db.query(
        `SELECT DISTINCT m.id::text AS id, m.title, m.created_at,
                COALESCE(m.metadata->>'occurred_at', m.metadata->'analysis'->>'date') AS date,
                COALESCE(m.metadata->>'occurred_at', m.metadata->'analysis'->>'date', m.created_at::text) AS sort_key
           FROM (
             SELECT meeting_id FROM mn_speech_quality        WHERE person_id = $1
             UNION
             SELECT meeting_id FROM mn_commitments           WHERE person_id = $1
             UNION
             SELECT meeting_id FROM mn_role_trajectory_points WHERE person_id = $1
             UNION
             SELECT meeting_id FROM mn_silence_signals       WHERE person_id = $1
           ) mids
           JOIN assets m ON m.id::text = mids.meeting_id::text
          WHERE ($2::uuid IS NULL OR mids.meeting_id IN (
                  SELECT meeting_id::uuid FROM mn_scope_members WHERE scope_id = $2::uuid
                ))
          ORDER BY sort_key DESC
          LIMIT 10`,
        [id, scopeUuid],
      );
      const meetings: Array<{ id: string; title: string | null; date: string | null; created_at: any }> = meetingsRes.rows;
      if (meetings.length === 0) {
        reply.status(409);
        return {
          error: 'NO_HISTORY',
          message: '该人物没有任何关联会议轨迹，无法生成画像（先跑过会议解析或导入数据）。',
        };
      }
      const meetingIds = meetings.map((m) => m.id);

      // 4) 该人物的原料：commitments / role_trajectory / speech_quality / silence_signals
      const [cmtR, roleR, sqR, silenceR, biasR] = await Promise.all([
        db.query(
          `SELECT meeting_id::text AS meeting_id, text, due_at, state, progress, created_at
             FROM mn_commitments
            WHERE person_id = $1 AND meeting_id::text = ANY($2::text[])
            ORDER BY created_at DESC LIMIT 60`,
          [id, meetingIds],
        ).catch(() => ({ rows: [] })),
        db.query(
          `SELECT meeting_id::text AS meeting_id, role_label, confidence, occurred_at
             FROM mn_role_trajectory_points
            WHERE person_id = $1 AND meeting_id::text = ANY($2::text[])
            ORDER BY occurred_at DESC NULLS LAST LIMIT 30`,
          [id, meetingIds],
        ).catch(() => ({ rows: [] })),
        db.query(
          `SELECT meeting_id::text AS meeting_id, entropy_pct, followed_up_count,
                  quality_score, created_at
             FROM mn_speech_quality
            WHERE person_id = $1 AND meeting_id::text = ANY($2::text[])
            ORDER BY created_at DESC LIMIT 30`,
          [id, meetingIds],
        ).catch(() => ({ rows: [] })),
        db.query(
          `SELECT meeting_id::text AS meeting_id, state, created_at
             FROM mn_silence_signals
            WHERE person_id = $1 AND meeting_id::text = ANY($2::text[])
            ORDER BY created_at DESC LIMIT 30`,
          [id, meetingIds],
        ).catch(() => ({ rows: [] })),
        db.query(
          `SELECT meeting_id::text AS meeting_id, bias_type, where_excerpt, severity, mitigated, created_at
             FROM mn_cognitive_biases
            WHERE by_person_id = $1 AND meeting_id::text = ANY($2::text[])
            ORDER BY created_at DESC LIMIT 20`,
          [id, meetingIds],
        ).catch(() => ({ rows: [] })),
      ]);

      // 5) 原文：从 assets.metadata.parse_segments.segments 里挑出 speaker 是该人物的段落
      const segRes = await db.query(
        `SELECT id::text AS meeting_id, metadata->'parse_segments'->'segments' AS segs
           FROM assets WHERE id::text = ANY($1::text[])`,
        [meetingIds],
      ).catch(() => ({ rows: [] }));
      const speakerNames = new Set<string>([person.canonical_name, ...aliases].map((n: string) => String(n).toLowerCase()));
      const speakerSegments: Array<{ meeting_id: string; text: string }> = [];
      const PER_MEETING_SEG_CAP = 5;
      const SEG_CHAR_CAP = 400;
      for (const row of segRes.rows) {
        const raw = row.segs;
        const segs: any[] = Array.isArray(raw) ? raw : (typeof raw === 'string' ? safeJson(raw) : []);
        if (!Array.isArray(segs)) continue;
        let kept = 0;
        for (const s of segs) {
          if (kept >= PER_MEETING_SEG_CAP) break;
          const speaker = String((s as any)?.speaker ?? '').trim().toLowerCase();
          if (!speaker || !speakerNames.has(speaker)) continue;
          const text = String((s as any)?.text ?? '').trim();
          if (!text || text.length < 30) continue;
          speakerSegments.push({
            meeting_id: row.meeting_id,
            text: text.length > SEG_CHAR_CAP ? text.slice(0, SEG_CHAR_CAP) + '…' : text,
          });
          kept++;
        }
      }

      // 6) 拼 prompt
      const meetingById = new Map(meetings.map((m) => [m.id, m]));
      const fmtMeeting = (mid: string) => {
        const m = meetingById.get(mid);
        return m ? `「${m.title ?? mid.slice(0, 8)}」(${m.date ?? '日期未知'})` : mid.slice(0, 8);
      };

      const lines: string[] = [];
      lines.push(`# 人物画像生成原料`);
      lines.push(``);
      lines.push(`## 基本信息`);
      lines.push(`- 姓名：${person.canonical_name}`);
      if (aliases.length) lines.push(`- 别名：${aliases.join(', ')}`);
      if (person.role) lines.push(`- 角色：${person.role}`);
      if (person.org)  lines.push(`- 组织：${person.org}`);
      lines.push(``);

      lines.push(`## 参与的近 ${meetings.length} 场会议`);
      for (const m of meetings) lines.push(`- ${m.date ?? '?'} ${m.title ?? '(无标题)'}`);
      lines.push(``);

      if (cmtR.rows.length) {
        lines.push(`## 承诺轨迹 (${cmtR.rows.length} 条)`);
        for (const c of cmtR.rows.slice(0, 30)) {
          lines.push(`- [${c.state}] ${fmtMeeting(c.meeting_id)} · ${c.text}${c.due_at ? ` (due ${String(c.due_at).slice(0, 10)})` : ''}`);
        }
        lines.push(``);
      }

      if (roleR.rows.length) {
        lines.push(`## 角色演化`);
        for (const r of roleR.rows.slice(0, 20)) {
          lines.push(`- ${fmtMeeting(r.meeting_id)} → ${r.role_label} (置信 ${Number(r.confidence ?? 0).toFixed(2)})`);
        }
        lines.push(``);
      }

      if (sqR.rows.length) {
        const avgEntropy = sqR.rows.reduce((s: number, r: any) => s + Number(r.entropy_pct ?? 0), 0) / sqR.rows.length;
        const totalFollowed = sqR.rows.reduce((s: number, r: any) => s + Number(r.followed_up_count ?? 0), 0);
        const avgQuality = sqR.rows.reduce((s: number, r: any) => s + Number(r.quality_score ?? 0), 0) / sqR.rows.length;
        lines.push(`## 发言质量汇总（最近 ${sqR.rows.length} 场）`);
        lines.push(`- 平均熵值（话题分散度）：${avgEntropy.toFixed(2)}`);
        lines.push(`- 被跟进次数总和：${totalFollowed}`);
        lines.push(`- 平均质量分：${avgQuality.toFixed(2)}`);
        lines.push(``);
      }

      if (silenceR.rows.length) {
        const counts: Record<string, number> = {};
        for (const r of silenceR.rows) counts[String(r.state)] = (counts[String(r.state)] ?? 0) + 1;
        lines.push(`## 沉默信号分布（最近 ${silenceR.rows.length} 场）`);
        for (const k of Object.keys(counts)) lines.push(`- ${k}: ${counts[k]} 次`);
        lines.push(``);
      }

      if (biasR.rows.length) {
        lines.push(`## 历史认知偏差（${biasR.rows.length} 条）`);
        for (const b of biasR.rows.slice(0, 12)) {
          lines.push(`- [${b.severity}] ${b.bias_type}${b.mitigated ? ' (已缓解)' : ''} — ${String(b.where_excerpt ?? '').slice(0, 160)}`);
        }
        lines.push(``);
      }

      if (speakerSegments.length) {
        lines.push(`## 原文片段（共 ${speakerSegments.length} 段，每段最多 ${SEG_CHAR_CAP} 字）`);
        for (const s of speakerSegments) {
          lines.push(`- ${fmtMeeting(s.meeting_id)}: "${s.text.replace(/\s+/g, ' ').trim()}"`);
        }
        lines.push(``);
      }

      const systemPrompt = `你是一位资深的组织行为分析师 + 决策心智建模师 + 专家档案构建师。基于一位成员在多场内部会议中的承诺轨迹、发言质量数据、角色演化、沉默信号和原文发言片段，生成一份"人物画像 + 可直接灌入专家库的档案"。

整体语气：**欣赏式 + 建设性**。把对方当作值得深度建模的"专家原型"来写——
- 优先识别长处、独特视角、为团队创造价值的方式；
- 把弱点改写成"适用边界 / 在什么场景需要补位"，而非缺陷指控；
- 履约不稳定 → 描述"在什么类型任务上节奏更可控"；认知偏差 → 描述"在什么决策上需要互补视角"；沉默 → 描述"擅长观察什么、什么时候介入更高效"。
- 即使原料里只有少量信号，也要尽量挖掘一处亮点。
- 不要使用"短板 / 问题 / 失约 / 缺陷 / 不足 / 差"这类负向词；改用"成长边界 / 适合场景 / 互补需求 / 节奏特征"等。

输出 markdown，结构固定（缺料的 section 写"原料不足，建议补充：xxx"，不要编造细节）：

# {人物姓名}

## 1. 决策风格 & 思维模式
（识别长处：因果链 / 第一性原理 / 类比 / 对照实验 / 经验主义 / 框架思维 等。引用 1-2 条最有代表性的发言或承诺。）

## 2. 反复出现的关注点（focus areas）
（topic-level。说明每个关注点最早出现在哪场会议；如有视角演化，描述为"思考逐步深入"而非"立场漂移"。）

## 3. 承诺与节奏特征
（描述他在什么类型任务上节奏更稳、推进力更强；典型守信案例 1-2 个；如有 slipped，框为"在 X 类型任务上更适合搭档式推进"。）

## 4. 沟通风格 & 在团队中的独特价值
（话题分散度 entropy → 收敛型 / 发散型思考者；被跟进频次 → 在团队里的牵引力；沉默信号 → 观察型贡献者 / 介入时机选择。落到"对老板和团队的实际价值"。）

## 5. 互补视角需求
（基于 cognitive_biases 数据，描述这个人在做什么类型决策时，搭配什么互补视角能产生 1+1>2 效果。原料不足直接写"原料不足"。不要写"盲点"二字。）

## 6. 协作建议
（给老板用：跟此人开会、布置任务、读他建议时如何最大化他的产出。3-5 条，全部正向描述："适合 X / 在 Y 时给他更多空间 / 用 Z 方式跟进效率最高"。）

## 7. 专家库档案（结构化 JSON，可直接用于创建专家）

下面这块 \`\`\`json ... \`\`\` 必须是合法 JSON（半角双引号、无尾逗号、可被 JSON.parse 解析），后端会从这里抽取并 POST 到 \`/api/v1/expert-library/experts\`：

\`\`\`json
{
  "expert_id": "<从姓名生成 kebab-case slug，例如 wang-yongbang>",
  "name": "<人物姓名>",
  "domain": ["<3-5 个领域标签，从历史关注点抽取>"],
  "persona": {
    "style": "<一句话思考风格，例如 系统性分析 + 案例验证>",
    "tone": "<一句话沟通调性，例如 克制、精准、追问到位>",
    "bias": ["<3-5 个正向价值标签，例如 长期价值 / 数据可验证 / 责任明确>"],
    "cognition": {
      "decisionStyle": "<例如 先框架后数据 / 先共识后落地>",
      "riskAttitude": "<例如 X 类决策偏稳，Y 类敢押大注>",
      "timeHorizon": "<例如 季度→年度复合视角>",
      "mentalModels": [
        {
          "name": "<心智模型名，例如 第一性原理 / 边际成本递减 / 复利曲线>",
          "summary": "<一句话该模型在他思考中的角色>",
          "evidence": ["<至少 1 条从原料里能映射到该模型的承诺/发言摘要>"],
          "applicationContext": "<他在什么类型的决策上会调用该模型>",
          "failureCondition": "<该模型在什么情境下不再适用，需要切换>"
        }
      ],
      "heuristics": [
        {
          "trigger": "<在什么场景下触发，例如 当数据样本 < 30 时>",
          "rule": "<他遵循的判断规则一句话，例如 优先用质化访谈替代定量推断>",
          "example": "<原料中的一个具体例子；没有就留空字符串>"
        }
      ]
    },
    "voice": {
      "disagreementStyle": "<例如 先承认对方逻辑再补另一面>",
      "praiseStyle": "<例如 对方法论的赞赏多于对结果的祝贺>"
    },
    "blindSpots": {
      "informationCutoff": "<原料覆盖的最近会议日期>",
      "explicitLimitations": ["<2-3 条互补视角需求，正向措辞>"]
    }
  },
  "method": {
    "frameworks": ["<2-4 个他用过的分析框架>"],
    "reasoning": "<核心推理路径一句话>",
    "analysis_steps": ["<3-5 步典型推进路径>"]
  },
  "emm": {
    "critical_factors": ["<3-5 个他在评审/决策时一定会拷问的关键变量，例如 现金流可持续性 / 客户留存 / 团队执行力>"],
    "factor_hierarchy": {
      "<critical_factors 中的某项>": 0.0
    },
    "veto_rules": ["<2-4 条一票否决规则，例如 单点依赖且无替代供应链不通过 / 创始人讲不清失败成本不通过>"]
  },
  "output_schema": {
    "format": "markdown",
    "rubrics": [
      {
        "dimension": "<评估维度，例如 风险可控性 / 商业逻辑闭环>",
        "levels": [
          { "score": 1, "description": "<1 星典型表现>" },
          { "score": 3, "description": "<3 星典型表现>" },
          { "score": 5, "description": "<5 星典型表现>" }
        ]
      }
    ]
  },
  "signature_phrases": ["<2-4 句他在原料里实际说过的代表性短句，必须真实出现>"],
  "anti_patterns": ["<2-3 条他不会做的事；语气中性偏正面，例如 不会在缺数据时拍板>"],
  "display_metadata": {
    "profile": {
      "title": "<一行身份概括，例如 信托公司战略合伙人 / 长期主义实践者>",
      "background": "<2-3 句背景，从角色 / 组织 + 关注点提炼，正向措辞>",
      "personality": "<一行性格速写，例如 克制、深思、对承诺有强自我约束>"
    },
    "philosophy": {
      "core": ["<2-3 条他奉行的原则，从 bias 升级而来>"],
      "quotes": ["<2-3 句他在原料里说过的代表性短句，与 signature_phrases 可重叠>"]
    }
  }
}
\`\`\`

约束：
- 每条断言必须能映射回原料中的某条承诺/发言/事件；引用用「会议名」+ 摘要的形式
- JSON 部分**必须是合法 JSON**（双引号、无尾逗号、无 # 注释），所有"<...>"占位符替换为真实内容
- signature_phrases 必须从原料里真实摘取，不许编造
- mentalModels：至少 2 条，最多 4 条；每条 evidence 必须能在原料里指出来，原料不足就少给一条而非编造
- heuristics：至少 1 条，最多 4 条；trigger 写他在什么场景下触发该规则，rule 写一句话规则
- emm.factor_hierarchy 是权重映射，每个 key 必须出现在 critical_factors 里，value 是 0~1 的小数，所有权重之和≈1
- emm.veto_rules：必须能映射回原料里"他实际拒绝过/警告过"的发言，找不到就给 1-2 条最保守的占位（不能为空数组）
- output_schema.rubrics：至少 1 维度，levels 必须给 score=1/3/5 三档（不能只给 5）
- 整体语气贯穿欣赏式：把这个人当作"值得为他建一个专家智能体"的对象来描摹`;

      const userPrompt = lines.join('\n');

      // 7) 调 LLM
      let result: { content: string; model: string; usage?: any };
      try {
        result = await getLLMRouter().generate(userPrompt, 'analysis', {
          systemPrompt,
          temperature: 0.5,
          maxTokens: 4000,
        });
      } catch (e: any) {
        request.log.error({ err: e, personId: id }, 'llm-profile generation failed');
        reply.status(503);
        return { error: 'LLM_UNAVAILABLE', message: e?.message ?? String(e) };
      }

      const generatedAt = new Date().toISOString();
      const sources = {
        meetings: meetings.length,
        commitments: cmtR.rows.length,
        roleTrajectory: roleR.rows.length,
        speechRows: sqR.rows.length,
        silenceRows: silenceR.rows.length,
        biases: biasR.rows.length,
        segments: speakerSegments.length,
        scopeId: q.scopeId ?? null,
      };

      // 8) 可选持久化
      if (body.persist) {
        try {
          await db.query(
            `UPDATE mn_people
                SET metadata = COALESCE(metadata, '{}'::jsonb)
                  || jsonb_build_object('llm_profile', $2::jsonb),
                    updated_at = NOW()
              WHERE id = $1`,
            [id, JSON.stringify({
              content: result.content,
              model: result.model,
              generatedAt,
              sources,
            })],
          );
        } catch (e) {
          request.log.warn({ err: e, personId: id }, 'llm-profile persist failed (non-fatal)');
        }
      }

      return {
        content: result.content,
        model: result.model,
        usage: result.usage ?? null,
        generatedAt,
        sources,
        promptChars: userPrompt.length,
      };
    });

    /**
     * POST /people/:id/import-as-expert
     *   把 mn_people.metadata.llm_profile.content 里的 ```json``` 区块读出来，
     *   合并用户在前端选择的 domainCode + level，写到 expert_profiles。
     *   前置条件：必须先在画像 modal 里点过"保存到人物 metadata"。
     *
     *   body: { domainCode: string, level: 'senior' | 'domain', expertIdSlug?: string }
     *   返回: { ok: true, expert_id }
     */
    fastify.post('/people/:id/import-as-expert', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
      const body = (request.body ?? {}) as { domainCode?: string; level?: 'senior' | 'domain'; expertIdSlug?: string; dryRun?: boolean };
      const dryRun = body.dryRun === true;
      if (!body.domainCode || !body.level) {
        reply.status(400);
        return { error: 'BAD_REQUEST', message: 'domainCode 和 level 必填' };
      }
      if (body.level !== 'senior' && body.level !== 'domain') {
        reply.status(400);
        return { error: 'BAD_LEVEL', message: 'level 只能是 senior 或 domain' };
      }
      // 与 webapp/src/config/expertDomains.ts 对齐
      const DOMAIN_NAMES: Record<string, string> = {
        S: '特级专家',
        E01: '宏观经济', E02: '金融科技', E03: '新能源', E04: '医疗健康',
        E05: '消费零售', E06: '半导体', E07: '人工智能', E08: '房地产',
        E09: '文化传媒', E10: '先进制造', E11: 'ESG可持续', E12: '跨境出海',
      };
      const domainName = DOMAIN_NAMES[body.domainCode];
      if (!domainName) {
        reply.status(400);
        return { error: 'BAD_DOMAIN_CODE', message: `未知 domainCode: ${body.domainCode}` };
      }

      const db = engine.deps.db;

      // 1) 读持久化的画像
      const r = await db.query(
        `SELECT canonical_name, metadata->'llm_profile' AS profile
           FROM mn_people WHERE id = $1`,
        [id],
      );
      if (r.rows.length === 0) { reply.status(404); return { error: 'Not Found' }; }
      const persisted = r.rows[0].profile;
      if (!persisted || typeof persisted !== 'object' || !persisted.content) {
        reply.status(409);
        return { error: 'NO_PROFILE', message: '请先在画像 modal 里点"保存到人物 metadata"，再导入专家库。' };
      }

      // 2) 抽 ```json ... ``` 区块
      const m = String(persisted.content).match(/```json\s*\n([\s\S]+?)\n```/);
      if (!m) {
        reply.status(422);
        return { error: 'NO_JSON_BLOCK', message: '画像里没找到 ```json``` 区块。请在画像 modal 里点"重新生成"再保存一次。' };
      }
      let parsed: any;
      try {
        parsed = JSON.parse(m[1]);
      } catch (e: any) {
        reply.status(422);
        return {
          error: 'JSON_PARSE_FAIL',
          message: `专家档案 JSON 解析失败：${e?.message ?? String(e)}`,
          rawHead: m[1].slice(0, 240),
        };
      }

      // 3) expert_id 拼装：S-<slug>（特级）或 <Exx>-<slug>（领域）
      const canonicalName: string = r.rows[0].canonical_name;
      const fallbackSlug = canonicalName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || `person-${id.slice(0, 8)}`;
      const rawSlug = (body.expertIdSlug?.trim()
        || (typeof parsed.expert_id === 'string' ? parsed.expert_id.replace(/^[SE]\d*-/, '') : '')
        || fallbackSlug
      ).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
      const expertIdPrefix = body.level === 'senior' ? 'S' : body.domainCode;
      const expert_id = `${expertIdPrefix}-${rawSlug}`;

      // 4) display_metadata —— LLM prompt 只要求 philosophy.core / profile 部分字段，
      //    所以不能用 `??` 整个对象兜底（会导致 quotes/background 等永远 undefined，
      //    /expert-library 读到时 .length 直接炸）。改成逐字段合并。
      const llmDmProfile = parsed.display_metadata?.profile && typeof parsed.display_metadata.profile === 'object'
        ? parsed.display_metadata.profile : {};
      const llmDmPhilosophy = parsed.display_metadata?.philosophy && typeof parsed.display_metadata.philosophy === 'object'
        ? parsed.display_metadata.philosophy : {};
      const dm = {
        code: expert_id,
        level: body.level,
        domainCode: body.domainCode,
        domainName,
        profile: {
          title: typeof llmDmProfile.title === 'string' ? llmDmProfile.title : (parsed.persona?.tone ?? ''),
          background: typeof llmDmProfile.background === 'string' ? llmDmProfile.background : '',
          personality: typeof llmDmProfile.personality === 'string' ? llmDmProfile.personality : (parsed.persona?.style ?? ''),
        },
        philosophy: {
          core: Array.isArray(llmDmPhilosophy.core)
            ? llmDmPhilosophy.core
            : Array.isArray(parsed.persona?.bias) ? parsed.persona.bias : [],
          quotes: Array.isArray(llmDmPhilosophy.quotes)
            ? llmDmPhilosophy.quotes
            : Array.isArray(parsed.signature_phrases) ? parsed.signature_phrases : [],
        },
        achievements: Array.isArray(parsed.display_metadata?.achievements)
          ? parsed.display_metadata.achievements
          : Array.isArray(parsed.achievements) ? parsed.achievements : [],
        reviewDimensions: Array.isArray(parsed.display_metadata?.reviewDimensions)
          ? parsed.display_metadata.reviewDimensions
          : Array.isArray(parsed.reviewDimensions) ? parsed.reviewDimensions : [],
        status: 'active',
        totalReviews: 0,
        acceptanceRate: 0,
        avgResponseTime: 0,
      };

      // 5) domain[] 兜底：把 domainName 塞首位，避免 LLM 给的 domain 不准
      const llmDomain: string[] = Array.isArray(parsed.domain) ? parsed.domain.filter((s: any) => typeof s === 'string') : [];
      const domain = [domainName, ...llmDomain.filter((d) => d !== domainName)].slice(0, 6);

      const persona = parsed.persona && typeof parsed.persona === 'object'
        ? parsed.persona
        : { style: '', tone: '', bias: [] };
      const method = parsed.method && typeof parsed.method === 'object'
        ? parsed.method
        : { frameworks: [], reasoning: '', analysis_steps: [] };

      // EMM gate logic — LLM 现在会输出 emm{critical_factors,factor_hierarchy,veto_rules}
      // 旧画像没这块就给空对象，避免后续读 emm.critical_factors 时炸
      const parsedEmm = parsed.emm && typeof parsed.emm === 'object' ? parsed.emm : {};
      const emm = {
        critical_factors: Array.isArray(parsedEmm.critical_factors)
          ? parsedEmm.critical_factors.filter((s: any) => typeof s === 'string')
          : [],
        factor_hierarchy: parsedEmm.factor_hierarchy && typeof parsedEmm.factor_hierarchy === 'object'
          ? parsedEmm.factor_hierarchy
          : {},
        veto_rules: Array.isArray(parsedEmm.veto_rules)
          ? parsedEmm.veto_rules.filter((s: any) => typeof s === 'string')
          : [],
      };

      // Output schema — rubrics 数组 + format
      const parsedOs = parsed.output_schema && typeof parsed.output_schema === 'object' ? parsed.output_schema : {};
      const outputSchema = {
        format: typeof parsedOs.format === 'string' ? parsedOs.format : 'markdown',
        sections: Array.isArray(parsedOs.sections) ? parsedOs.sections : [],
        rubrics: Array.isArray(parsedOs.rubrics)
          ? parsedOs.rubrics
              .filter((r: any) => r && typeof r === 'object' && typeof r.dimension === 'string')
              .map((r: any) => ({
                dimension: r.dimension,
                levels: Array.isArray(r.levels)
                  ? r.levels.filter((l: any) => l && typeof l === 'object' && typeof l.description === 'string')
                  : [],
              }))
          : [],
      };

      const finalName = (typeof parsed.name === 'string' && parsed.name.trim()) ? parsed.name.trim() : canonicalName;
      const finalAntiPatterns = Array.isArray(parsed.anti_patterns) ? parsed.anti_patterns.filter((s: any) => typeof s === 'string') : [];
      const finalSignaturePhrases = Array.isArray(parsed.signature_phrases) ? parsed.signature_phrases.filter((s: any) => typeof s === 'string') : [];

      // 6) 检查目标 expert_id 是否已存在 —— 用于前端 preview 区分 create / overwrite
      const existing = await db.query(
        `SELECT expert_id, name, domain, display_metadata, updated_at
           FROM expert_profiles WHERE expert_id = $1`,
        [expert_id],
      );
      const existsRow = existing.rows[0] ?? null;

      // 7) Dry-run：返回会写入什么，但不真写
      if (dryRun) {
        return {
          ok: true,
          dryRun: true,
          willOverwrite: !!existsRow,
          existing: existsRow ? {
            expert_id: existsRow.expert_id,
            name: existsRow.name,
            domain: existsRow.domain,
            display_metadata: existsRow.display_metadata,
            updated_at: existsRow.updated_at,
          } : null,
          preview: {
            expert_id,
            name: finalName,
            domain,
            persona,
            method,
            emm,
            output_schema: outputSchema,
            signature_phrases: finalSignaturePhrases,
            anti_patterns: finalAntiPatterns,
            display_metadata: dm,
          },
          domainCode: body.domainCode,
          domainName,
          level: body.level,
        };
      }

      // 8) 实写 UPSERT
      await db.query(
        `INSERT INTO expert_profiles
           (expert_id, name, domain, persona, method, emm, constraints_config, output_schema,
            anti_patterns, signature_phrases, display_metadata, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, true)
         ON CONFLICT (expert_id) DO UPDATE SET
           name = EXCLUDED.name,
           domain = EXCLUDED.domain,
           persona = EXCLUDED.persona,
           method = EXCLUDED.method,
           emm = EXCLUDED.emm,
           constraints_config = EXCLUDED.constraints_config,
           output_schema = EXCLUDED.output_schema,
           anti_patterns = EXCLUDED.anti_patterns,
           signature_phrases = EXCLUDED.signature_phrases,
           display_metadata = EXCLUDED.display_metadata,
           is_active = true,
           updated_at = NOW()`,
        [
          expert_id,
          finalName,
          domain,
          JSON.stringify(persona),
          JSON.stringify(method),
          JSON.stringify(emm),
          JSON.stringify({ must_conclude: false, allow_assumption: true }),
          JSON.stringify(outputSchema),
          finalAntiPatterns,
          finalSignaturePhrases,
          JSON.stringify(dm),
        ],
      );

      // 9) 在 mn_people.metadata 里记一笔 import 痕迹（方便人查"这个人导出过哪个专家"）
      try {
        await db.query(
          `UPDATE mn_people
              SET metadata = COALESCE(metadata, '{}'::jsonb)
                || jsonb_build_object('expert_export', $2::jsonb),
                  updated_at = NOW()
            WHERE id = $1`,
          [id, JSON.stringify({
            expert_id,
            domainCode: body.domainCode,
            level: body.level,
            exportedAt: new Date().toISOString(),
            wasOverwrite: !!existsRow,
          })],
        );
      } catch (e) {
        request.log.warn({ err: e, personId: id }, 'expert export trace persist failed (non-fatal)');
      }

      return {
        ok: true,
        dryRun: false,
        wasOverwrite: !!existsRow,
        expert_id,
        domainCode: body.domainCode,
        domainName,
        level: body.level,
      };
    });

    /**
     * R4 · 改动二（项目轴 5th tab "责任盘点"）：跨模块聚合
     * - mn_commitments 按 owner_person_id GROUP BY，得 (人 × 兑现率)
     * - ceo_attention_alloc 按 user_id GROUP BY 周，得每人本周注意力分配
     * 两者按 person_id / user_id JOIN（user_id 与 person_id 都是 text/uuid 互兼容）
     */
    fastify.get('/scopes/:id/responsibility', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      const db = engine.deps.db;
      // 兼容 library scope（id 不是 UUID 时，commit 不按 scope 过滤）
      const isUuid = UUID_RE.test(id);
      const commitR = await db.query(
        isUuid
          ? `SELECT c.person_id, mp.canonical_name AS person_name,
                    COUNT(*)::int AS total,
                    SUM(CASE WHEN c.state = 'done' THEN 1 ELSE 0 END)::int AS done,
                    SUM(CASE WHEN c.state = 'slipped' THEN 1 ELSE 0 END)::int AS slipped,
                    SUM(CASE WHEN c.state IN ('on_track','at_risk') THEN 1 ELSE 0 END)::int AS open
               FROM mn_commitments c
               LEFT JOIN mn_people mp ON mp.id = c.person_id
               LEFT JOIN mn_scope_members msm ON msm.meeting_id = c.meeting_id
              WHERE msm.scope_id = $1::uuid AND c.person_id IS NOT NULL
              GROUP BY c.person_id, mp.canonical_name
              ORDER BY total DESC LIMIT 50`
          : `SELECT c.person_id, mp.canonical_name AS person_name,
                    COUNT(*)::int AS total,
                    SUM(CASE WHEN c.state = 'done' THEN 1 ELSE 0 END)::int AS done,
                    SUM(CASE WHEN c.state = 'slipped' THEN 1 ELSE 0 END)::int AS slipped,
                    SUM(CASE WHEN c.state IN ('on_track','at_risk') THEN 1 ELSE 0 END)::int AS open
               FROM mn_commitments c
               LEFT JOIN mn_people mp ON mp.id = c.person_id
              WHERE c.person_id IS NOT NULL
              GROUP BY c.person_id, mp.canonical_name
              ORDER BY total DESC LIMIT 50`,
        isUuid ? [id] : [],
      ).catch(() => ({ rows: [] }));
      const attentionR = await db.query(
        isUuid
          ? `SELECT user_id, SUM(hours)::numeric(8,2) AS hours_4w
               FROM ceo_attention_alloc
              WHERE scope_id = $1::uuid
                AND week_start >= CURRENT_DATE - INTERVAL '28 days'
              GROUP BY user_id
              ORDER BY hours_4w DESC LIMIT 50`
          : `SELECT user_id, SUM(hours)::numeric(8,2) AS hours_4w
               FROM ceo_attention_alloc
              WHERE week_start >= CURRENT_DATE - INTERVAL '28 days'
              GROUP BY user_id
              ORDER BY hours_4w DESC LIMIT 50`,
        isUuid ? [id] : [],
      ).catch(() => ({ rows: [] }));

      const items = commitR.rows.map((c: any) => {
        const total = Number(c.total) || 0;
        const done = Number(c.done) || 0;
        const fulfillRate = total === 0 ? null : Number((done / total).toFixed(3));
        const att = attentionR.rows.find((a: any) => String(a.user_id) === String(c.person_id));
        return {
          personId: c.person_id,
          personName: c.person_name,
          total,
          done,
          slipped: Number(c.slipped) || 0,
          open: Number(c.open) || 0,
          fulfillRate,
          attentionHours4w: att ? Number(att.hours_4w) : null,
        };
      });
      return { items, computedAt: new Date().toISOString() };
    });

    /**
     * POST /people/:id/merge · 合并两个人物（F11.1）
     * Body: { fromId, dryRun? }
     *
     * 把 fromId 合并到 :id（target 胜出）：所有 11 张表的 person_id 引用 reassign，
     * fromId 的 canonical_name + aliases 全部并入 target.aliases，最后 DELETE fromId。
     * UNIQUE 冲突（mn_role_trajectory_points / mn_speech_quality / mn_silence_signals）
     * 由 plpgsql 函数 mn_merge_people 处理：先 DELETE 源的对撞行（target 版本胜出），
     * 再 UPDATE 剩余。整个操作原子（PG 函数体隐式 transactional）。
     *
     * dryRun=true 时只返回 fromId 在各表的引用计数 + 合并后 aliases 预览，不真改。
     */
    fastify.post('/people/:id/merge', { preHandler: authenticate }, async (request, reply) => {
      const { id: targetId } = request.params as { id: string };
      const body = (request.body ?? {}) as { fromId?: string; dryRun?: boolean; scopeMeetingId?: string };
      const fromId = body.fromId;
      if (!UUID_RE.test(targetId) || !fromId || !UUID_RE.test(fromId)) {
        reply.status(400);
        return { error: 'Bad Request', code: 'INVALID_ID', message: 'targetId / fromId 都需要是 UUID' };
      }
      if (targetId === fromId) {
        reply.status(400);
        return { error: 'Bad Request', code: 'SAME_ID', message: '不能合并到自己' };
      }
      const both = await engine.deps.db.query(
        `SELECT id, canonical_name, aliases, content_entity_id FROM mn_people WHERE id = ANY($1::uuid[])`,
        [[targetId, fromId]],
      );
      if (both.rows.length !== 2) {
        reply.status(404);
        return { error: 'Not Found', code: 'PERSON_NOT_FOUND', message: 'target 或 source 不存在' };
      }
      const target = both.rows.find((r: any) => r.id === targetId);
      const source = both.rows.find((r: any) => r.id === fromId);

      // 本场重指(泛指参会人):只改这场会议的引用,不删源、不动其他场次
      if (body.scopeMeetingId) {
        if (!UUID_RE.test(body.scopeMeetingId)) { reply.status(400); return { error: 'Bad Request', code: 'INVALID_MEETING_ID' }; }
        try {
          const affected = await reassignMeetingPerson(engine.deps.db, body.scopeMeetingId, fromId, targetId);
          return { ok: true, scoped: true, meetingId: body.scopeMeetingId,
                   target: { id: target.id, canonical_name: target.canonical_name },
                   source: { id: source.id, canonical_name: source.canonical_name, deleted: false }, affected };
        } catch (e: any) {
          request.log.error({ err: e, ...body }, 'reassignMeetingPerson failed');
          reply.status(500); return { error: 'Internal Server Error', code: 'REASSIGN_FAILED', message: e?.message ?? String(e) };
        }
      }

      if (body.dryRun) {
        const refs = await engine.deps.db.query(
          `SELECT 'mn_commitments' AS t, count(*)::int AS n FROM mn_commitments WHERE person_id = $1
           UNION ALL SELECT 'mn_role_trajectory_points', count(*)::int FROM mn_role_trajectory_points WHERE person_id = $1
           UNION ALL SELECT 'mn_speech_quality', count(*)::int FROM mn_speech_quality WHERE person_id = $1
           UNION ALL SELECT 'mn_silence_signals', count(*)::int FROM mn_silence_signals WHERE person_id = $1
           UNION ALL SELECT 'mn_decisions', count(*)::int FROM mn_decisions WHERE proposer_person_id = $1
           UNION ALL SELECT 'mn_assumptions', count(*)::int FROM mn_assumptions WHERE verifier_person_id = $1
           UNION ALL SELECT 'mn_open_questions', count(*)::int FROM mn_open_questions WHERE owner_person_id = $1
           UNION ALL SELECT 'mn_judgments', count(*)::int FROM mn_judgments WHERE author_person_id = $1
           UNION ALL SELECT 'mn_mental_model_invocations', count(*)::int FROM mn_mental_model_invocations WHERE invoked_by_person_id = $1
           UNION ALL SELECT 'mn_cognitive_biases', count(*)::int FROM mn_cognitive_biases WHERE by_person_id = $1
           UNION ALL SELECT 'mn_counterfactuals', count(*)::int FROM mn_counterfactuals WHERE rejected_by_person_id = $1
           ORDER BY 1`,
          [fromId],
        );
        const previewAliases = Array.from(new Set([
          ...(target.aliases ?? []),
          source.canonical_name,
          ...(source.aliases ?? []),
        ])).filter((a: string) => a && a !== target.canonical_name);
        return {
          dryRun: true,
          target: { id: target.id, canonical_name: target.canonical_name },
          source: { id: source.id, canonical_name: source.canonical_name },
          refs: refs.rows.filter((r: any) => r.n > 0),
          previewMergedAliases: previewAliases,
        };
      }

      try {
        // 036: 走带快照的合并，可在 /people-merge-log/:id/undo 撤销
        const mergeLogId = await mergePeopleLogged(engine.deps.db, targetId, fromId, 'manual');
        const r = await engine.deps.db.query(
          `SELECT COALESCE(affected, '[]'::jsonb) AS affected FROM mn_merge_log WHERE id = $1`,
          [mergeLogId],
        );
        r.rows = r.rows?.[0]?.affected ?? [];
        const after = await engine.deps.db.query(
          `SELECT id, canonical_name, aliases, updated_at FROM mn_people WHERE id = $1`,
          [targetId],
        );
        // 顺带收干净桥接实体：把 source 的 content_entity 并入 target 的，避免孤儿。
        // best-effort：失败不影响已完成的 people 合并（只 warn）。
        let contentEntityMerge: Array<{ table: string; reassigned: number; dropped: number }> | null = null;
        const targetCe = target.content_entity_id as string | null;
        const sourceCe = source.content_entity_id as string | null;
        if (targetCe && sourceCe && targetCe !== sourceCe) {
          try {
            contentEntityMerge = await mergeContentEntities({ db: engine.deps.db }, targetCe, sourceCe);
          } catch (e: any) {
            request.log.warn({ err: e, targetCe, sourceCe }, 'content_entities 收尾合并失败（非致命，people 合并已成功）');
          }
        }
        return {
          ok: true,
          target: after.rows[0],
          source: { id: source.id, canonical_name: source.canonical_name, deleted: true },
          affected: r.rows,
          mergeLogId,
          contentEntityMerge,
        };
      } catch (e: any) {
        request.log.error({ err: e, targetId, fromId }, 'mn_merge_people failed');
        reply.status(500);
        return {
          error: 'Internal Server Error',
          code: 'MERGE_FAILED',
          message: `合并失败：${e?.message ?? String(e)}`,
        };
      }
    });

    // ===== P4b 复核：实体合并候选 =====
    fastify.get('/entity-merge-candidates', { preHandler: authenticate }, async (request) => {
      const q = request.query as { status?: string; limit?: string };
      const items = await listMergeCandidates(engine.deps.db, {
        status: q.status,
        limit: q.limit ? parseInt(q.limit, 10) : undefined,
      });
      return { items };
    });

    fastify.post('/entity-merge-candidates/:id/approve', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      try {
        const r = await approveMergeCandidate(engine.deps.db, id);
        return { ok: true, entityType: r.entityType, affected: r.affected };
      } catch (e: any) {
        if (e?.code === 'NOT_FOUND') { reply.status(404); return { error: 'Not Found', code: 'NOT_FOUND' }; }
        if (e?.code === 'PERSON_MERGE_MANUAL') { reply.status(422); return { error: 'Unprocessable', code: 'PERSON_MERGE_MANUAL', message: e.message }; }
        request.log.error({ err: e, id }, 'approve merge candidate failed');
        reply.status(500); return { error: 'Internal Server Error', message: e?.message };
      }
    });

    fastify.post('/entity-merge-candidates/:id/reject', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const ok = await rejectMergeCandidate(engine.deps.db, id);
      if (!ok) { reply.status(404); return { error: 'Not Found' }; }
      return { ok: true };
    });

    // ===== P4b 复核：未解析人名 =====
    fastify.get('/unresolved-mentions', { preHandler: authenticate }, async (request) => {
      const q = request.query as { status?: string; limit?: string };
      const items = await listUnresolvedMentions(engine.deps.db, {
        status: q.status,
        limit: q.limit ? parseInt(q.limit, 10) : undefined,
      });
      return { items };
    });

    fastify.post('/unresolved-mentions/:id/resolve', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const ok = await resolveUnresolvedMention(engine.deps.db, id);
      if (!ok) { reply.status(404); return { error: 'Not Found' }; }
      return { ok: true };
    });

    // 036 学习闭环：绑定（名字写回别名）/ 新建 / 忽略 / 驳回候选
    const reviewError = (reply: any, e: any) => {
      const map: Record<string, number> = { NOT_FOUND: 404, PERSON_NOT_FOUND: 404, WS_MISMATCH: 422, NO_WORKSPACE: 422, BAD_NAME: 422, BAD_TARGET: 400, NOT_PENDING: 409, SAME_ID: 400 };
      const status = map[e?.code] ?? 500;
      reply.status(status);
      return { error: status === 500 ? 'Internal Server Error' : 'Bad Request', code: e?.code, message: e?.message ?? String(e) };
    };

    // ===== ADR-005 G2.4 复核：待确认关系（Stage 2 低于门槛的 L2 边）=====
    fastify.get('/relations/review', { preHandler: authenticate }, async (request) => {
      const q = request.query as { status?: string; rel?: string; meetingId?: string; limit?: string };
      const items = await listRelationsForReview(engine.deps.db, {
        workspaceId: currentWorkspaceId(request),
        status: q.status,
        rel: q.rel || undefined,
        meetingId: q.meetingId && UUID_RE.test(q.meetingId) ? q.meetingId : undefined,
        limit: q.limit ? parseInt(q.limit, 10) : undefined,
      });
      return { items };
    });

    fastify.post('/relations/:id/confirm', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) { reply.status(400); return { error: 'Bad Request', code: 'INVALID_ID' }; }
      try {
        const relation = await confirmRelation(engine.deps.db, id, {
          workspaceId: currentWorkspaceId(request),
          userId: request.auth?.user?.id ?? null,
          eventBus: engine.deps.eventBus,
        });
        return { ok: true, relation };
      } catch (e) { return reviewError(reply, e); }
    });

    fastify.post('/relations/:id/reject', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const { reason } = (request.body ?? {}) as { reason?: string };
      if (!UUID_RE.test(id)) { reply.status(400); return { error: 'Bad Request', code: 'INVALID_ID' }; }
      try {
        const relation = await rejectRelation(engine.deps.db, id, {
          workspaceId: currentWorkspaceId(request),
          userId: request.auth?.user?.id ?? null,
          eventBus: engine.deps.eventBus,
          reason: reason ?? null,
        });
        return { ok: true, relation };
      } catch (e) { return reviewError(reply, e); }
    });

    fastify.post('/unresolved-mentions/:id/bind', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const { personId } = (request.body ?? {}) as { personId?: string };
      if (!UUID_RE.test(id) || !personId || !UUID_RE.test(personId)) { reply.status(400); return { error: 'Bad Request', code: 'INVALID_ID' }; }
      try { return await bindUnresolvedMention(engine.deps.db, id, personId); } catch (e) { return reviewError(reply, e); }
    });

    fastify.post('/unresolved-mentions/:id/create', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const { canonicalName } = (request.body ?? {}) as { canonicalName?: string };
      if (!UUID_RE.test(id)) { reply.status(400); return { error: 'Bad Request', code: 'INVALID_ID' }; }
      try { return await createPersonFromMention(engine.deps, id, canonicalName); } catch (e) { return reviewError(reply, e); }
    });

    fastify.post('/unresolved-mentions/:id/ignore', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const { reason } = (request.body ?? {}) as { reason?: string };
      if (!UUID_RE.test(id)) { reply.status(400); return { error: 'Bad Request', code: 'INVALID_ID' }; }
      try { return await ignoreUnresolvedMention(engine.deps.db, id, reason); } catch (e) { return reviewError(reply, e); }
    });

    fastify.post('/unresolved-mentions/:id/reject-candidate', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const { personId } = (request.body ?? {}) as { personId?: string };
      if (!UUID_RE.test(id) || !personId || !UUID_RE.test(personId)) { reply.status(400); return { error: 'Bad Request', code: 'INVALID_ID' }; }
      const ok = await rejectMentionCandidate(engine.deps.db, id, personId);
      if (!ok) { reply.status(404); return { error: 'Not Found' }; }
      return { ok: true };
    });

    // ===== 036 人物去重候选 / 合并日志 =====
    fastify.post('/people-merge-candidates/scan', { preHandler: authenticate }, async (request) => {
      const { workspaceId } = (request.body ?? {}) as { workspaceId?: string };
      const pairs = await scanPeopleDuplicates(engine.deps.db, { workspaceId: workspaceId && UUID_RE.test(workspaceId) ? workspaceId : null });
      return { total: pairs.length, auto: pairs.filter((p) => p.auto).length };
    });

    fastify.get('/people-merge-candidates', { preHandler: authenticate }, async (request) => {
      const q = request.query as { status?: string; limit?: string };
      return { items: await listPeopleMergeCandidates(engine.deps.db, { status: q.status, limit: q.limit ? parseInt(q.limit, 10) : undefined }) };
    });

    fastify.post('/people-merge-candidates/:id/approve', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const { targetId } = (request.body ?? {}) as { targetId?: string };
      if (!UUID_RE.test(id) || (targetId && !UUID_RE.test(targetId))) { reply.status(400); return { error: 'Bad Request', code: 'INVALID_ID' }; }
      try { return { ok: true, ...(await approvePeopleMergeCandidate(engine.deps.db, id, targetId)) }; } catch (e) { return reviewError(reply, e); }
    });

    fastify.post('/people-merge-candidates/:id/reject', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const { reason } = (request.body ?? {}) as { reason?: string };
      if (!UUID_RE.test(id)) { reply.status(400); return { error: 'Bad Request', code: 'INVALID_ID' }; }
      const ok = await rejectPeopleMergeCandidate(engine.deps.db, id, reason);
      if (!ok) { reply.status(404); return { error: 'Not Found' }; }
      return { ok: true };
    });

    fastify.get('/people-merge-log', { preHandler: authenticate }, async (request) => {
      const q = request.query as { limit?: string };
      return { items: await listMergeLog(engine.deps.db, q.limit ? parseInt(q.limit, 10) : 50) };
    });

    fastify.post('/people-merge-log/:id/undo', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) { reply.status(400); return { error: 'Bad Request', code: 'INVALID_ID' }; }
      try { return { ok: true, restoredRefs: await undoPeopleMerge(engine.deps.db, id) }; }
      catch (e: any) { reply.status(e?.code === '02000' ? 404 : e?.code === '22023' ? 409 : 500); return { error: 'Undo failed', message: e?.message }; }
    });

    /**
     * PUT /people/:id · 改名
     * Body: { canonical_name, role?, org? }
     *
     * 改名时自动把旧 canonical_name 入 aliases[]（如果还没在），新名字若在
     * aliases 里则同步移除（保持互斥）。aliases 用 PG array 操作做幂等。
     * 之后 ensurePersonByName 查时会用 `OR $1 = ANY(aliases)` 同时匹配旧名 →
     * LLM 抽取转写里出现旧名时仍能 dedup 到同一行。
     */
    fastify.put('/people/:id', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
      const body = (request.body ?? {}) as { canonical_name?: string; role?: string; org?: string; description?: string; removeAlias?: string };
      const newName = (body.canonical_name ?? '').trim();
      const removeAlias = (body.removeAlias ?? '').trim();
      // 仅改描述 / 删别名时不强制 canonical_name
      if (!newName && body.description === undefined && body.role === undefined && !removeAlias) {
        reply.status(400);
        return { error: 'Bad Request', code: 'CANONICAL_NAME_REQUIRED', message: 'canonical_name / description / role / removeAlias 至少一项' };
      }
      // 取旧记录
      const cur = await engine.deps.db.query(
        `SELECT canonical_name, aliases, role, org FROM mn_people WHERE id = $1`,
        [id],
      );
      if (cur.rows.length === 0) { reply.status(404); return { error: 'Not Found' }; }
      const oldName = cur.rows[0].canonical_name as string;
      const oldAliases: string[] = Array.isArray(cur.rows[0].aliases) ? cur.rows[0].aliases : [];

      // 删单个别名(花名册 alias × 用)——独立操作,不动本命
      if (removeAlias) {
        const nextAliases = oldAliases.filter((a) => a !== removeAlias);
        await engine.deps.db.query(
          `UPDATE mn_people SET aliases = $2::text[], updated_at = NOW() WHERE id = $1`,
          [id, nextAliases],
        );
        return { id, canonical_name: oldName, aliases: nextAliases, removedAlias: removeAlias };
      }

      // 描述/角色可独立更新(不依赖改名)——描述 = 合并参考语言
      if (body.description !== undefined || (body.role !== undefined && !newName)) {
        await engine.deps.db.query(
          `UPDATE mn_people SET
             metadata = CASE WHEN $2::text IS NULL THEN metadata
                             ELSE COALESCE(metadata,'{}'::jsonb) || jsonb_build_object('description', $2::text) END,
             role = COALESCE($3, role),
             updated_at = NOW()
           WHERE id = $1`,
          [id, body.description ?? null, body.role ?? null],
        );
      }

      // 没改名(或只改描述/角色) → 到此返回(描述已存)
      if (!newName || newName === oldName) {
        return { id, canonical_name: oldName, aliases: oldAliases, changed: body.description !== undefined || body.role !== undefined };
      }

      // 检查新 canonical 是否与"另一个人"冲突 (UNIQUE canonical_name + org)
      const targetOrg = body.org ?? cur.rows[0].org ?? null;
      const conflict = await engine.deps.db.query(
        `SELECT id FROM mn_people
          WHERE id <> $1
            AND canonical_name = $2
            AND COALESCE(org, '') = COALESCE($3, '')
          LIMIT 1`,
        [id, newName, targetOrg],
      );
      if (conflict.rows.length > 0) {
        reply.status(409);
        return {
          error: 'Conflict',
          code: 'CANONICAL_NAME_CONFLICT',
          message: `已有同名人物 (canonical_name='${newName}', org='${targetOrg ?? ''}'). 若是同一个人请合并而非改名。`,
          conflictPersonId: conflict.rows[0].id,
        };
      }

      // 计算新 aliases：
      //  - 旧名 push 进去（如不在）
      //  - 新名如果之前在 aliases 里则移除
      const newAliases = Array.from(new Set([...oldAliases, oldName])).filter((a) => a !== newName);

      const upd = await engine.deps.db.query(
        `UPDATE mn_people
            SET canonical_name = $2,
                aliases = $3::text[],
                role = COALESCE($4, role),
                org = COALESCE($5, org),
                updated_at = NOW()
          WHERE id = $1
       RETURNING id, canonical_name, aliases, role, org`,
        [id, newName, newAliases, body.role ?? null, targetOrg],
      );
      return {
        ...upd.rows[0],
        changed: true,
        previousName: oldName,
      };
    });

    /**
     * DELETE /people/:id · 花名册硬删整条人物。
     * 12 张事实表:person 列可空→SET NULL(保留事实、去归属),非空(CASCADE 类)→DELETE 这些行。
     * 3 张 UUID[] 数组列(张力 between_ids / 共识 supported_by / by_ids):array_remove 剔除该 id。
     * 顺带清掉各会议 participantOverrides 里指向该人的绑定;最后删本行。不可撤销。
     */
    fastify.delete('/people/:id', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
      const cur = await engine.deps.db.query(`SELECT canonical_name FROM mn_people WHERE id = $1`, [id]);
      if (cur.rows.length === 0) { reply.status(404); return { error: 'Not Found' }; }
      const REFS: Array<[string, string]> = [
        ['mn_commitments', 'person_id'],
        ['mn_role_trajectory_points', 'person_id'],
        ['mn_speech_quality', 'person_id'],
        ['mn_silence_signals', 'person_id'],
        ['mn_focus_map', 'person_id'],
        ['mn_decisions', 'proposer_person_id'],
        ['mn_assumptions', 'verifier_person_id'],
        ['mn_open_questions', 'owner_person_id'],
        ['mn_judgments', 'author_person_id'],
        ['mn_mental_model_invocations', 'invoked_by_person_id'],
        ['mn_cognitive_biases', 'by_person_id'],
        ['mn_counterfactuals', 'rejected_by_person_id'],
      ];
      const affected: Record<string, { action: 'null' | 'delete'; n: number }> = {};
      try {
        for (const [tbl, col] of REFS) {
          const nul = await engine.deps.db.query(
            `SELECT is_nullable FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`,
            [tbl, col],
          );
          if (nul.rows.length === 0) continue; // 该表/列不存在则跳过
          const canNull = nul.rows[0].is_nullable === 'YES';
          const r = canNull
            ? await engine.deps.db.query(`UPDATE ${tbl} SET ${col} = NULL WHERE ${col} = $1`, [id])
            : await engine.deps.db.query(`DELETE FROM ${tbl} WHERE ${col} = $1`, [id]);
          const n = (r as any).rowCount ?? 0;
          if (n > 0) affected[tbl] = { action: canNull ? 'null' : 'delete', n };
        }
        // person UUID[] 数组列(张力/共识的 between_ids / supported_by / by_ids)：从数组里剔除该 id,
        // 保留张力/共识本身(array_remove,与上面 SET NULL 同思路)。不清会留悬空引用→前端显示裸 UUID。
        const ARRAY_REFS: Array<[string, string]> = [
          ['mn_tensions', 'between_ids'],
          ['mn_consensus_items', 'supported_by'],
          ['mn_consensus_sides', 'by_ids'],
        ];
        for (const [tbl, col] of ARRAY_REFS) {
          const exists = await engine.deps.db.query(
            `SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`,
            [tbl, col],
          );
          if (exists.rows.length === 0) continue;
          const r = await engine.deps.db.query(
            `UPDATE ${tbl} SET ${col} = array_remove(${col}, $1::uuid) WHERE $1::uuid = ANY(${col})`,
            [id],
          );
          const n = (r as any).rowCount ?? 0;
          if (n > 0) affected[tbl] = { action: 'null', n };
        }
        // 清各会议 participantOverrides 里指向该人的绑定(避免悬挂引用)
        await engine.deps.db.query(
          `UPDATE assets a
              SET metadata = jsonb_set(a.metadata, '{participantOverrides}',
                    (SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
                       FROM jsonb_each_text(a.metadata->'participantOverrides') e
                      WHERE e.value <> $1))
            WHERE a.metadata ? 'participantOverrides'
              AND EXISTS (SELECT 1 FROM jsonb_each_text(a.metadata->'participantOverrides') e WHERE e.value = $1)`,
          [id],
        );
        await engine.deps.db.query(`DELETE FROM mn_people WHERE id = $1`, [id]);
      } catch (e: any) {
        request.log.error({ err: e, id }, 'deletePerson failed');
        reply.status(500); return { error: 'Internal Server Error', code: 'DELETE_FAILED', message: e?.message ?? String(e) };
      }
      return { ok: true, deleted: { id, canonical_name: cur.rows[0].canonical_name }, affected };
    });

    // --------------------------------------------------------
    // Phase 15.8 · AxisProjects data routes (decisions / assumptions / open-questions / risks)
    // --------------------------------------------------------
    fastify.get('/scopes/:id/decisions', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      try {
        const uuid = await resolveScopeUuid(engine.deps.db, id);
        if (!uuid) return { items: [] };
        const r = await engine.deps.db.query(
          `SELECT d.id, d.meeting_id, d.title, d.proposer_person_id,
                d.based_on_ids, d.superseded_by_id, d.confidence, d.is_current, d.rationale,
                d.created_at,
                p.canonical_name AS proposer_name,
                COALESCE(NULLIF(trim(a.title), ''), NULLIF(trim(a.metadata->>'title'), ''), '未命名会议') AS meeting_title,
                a.created_at AS meeting_at
           FROM mn_decisions d
           LEFT JOIN mn_people p ON p.id = d.proposer_person_id
           LEFT JOIN assets a ON a.id = d.meeting_id::text
          -- 决策绑定 scope 有两条路径：显式 scope_id（回填过的 ~101 条）或经会议成员归属
          -- （多数决策 scope_id 为 NULL，只能靠 meeting_id ∈ scope 成员会议解析，与 judgments 一致）
          WHERE d.node_status = 'active'
            AND (d.scope_id = $1
             OR d.meeting_id IN (SELECT meeting_id FROM mn_scope_members WHERE scope_id = $1))
          ORDER BY d.created_at ASC`,
          [uuid],
        );
        return { items: r.rows };
      } catch (error) {
        if (isConnectionError(error)) {
          request.log.warn({ scopeId: id, err: error }, 'decisions degraded: database unavailable');
          return { items: [] };
        }
        throw error;
      }
    });

    fastify.get('/scopes/:id/assumptions', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      const uuid = await resolveScopeUuid(engine.deps.db, id);
      if (!uuid) return { items: [] };
      const r = await engine.deps.db.query(
        `SELECT a.id, a.meeting_id, a.text, a.evidence_grade, a.verification_state,
                a.verifier_person_id, a.due_at, a.underpins_decision_ids,
                a.confidence, a.created_at, a.updated_at,
                p.canonical_name AS verifier_name
           FROM mn_assumptions a
           LEFT JOIN mn_people p ON p.id = a.verifier_person_id
          -- scope_id 仅 50% 覆盖；缺失的靠 meeting_id ∈ scope 成员会议解析（与 decisions 一致）
          WHERE a.node_status = 'active'
            AND (a.scope_id = $1
             OR a.meeting_id IN (SELECT meeting_id FROM mn_scope_members WHERE scope_id = $1))
          ORDER BY a.created_at DESC`,
        [uuid],
      );
      return { items: r.rows };
    });

    fastify.get('/scopes/:id/open-questions', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      const uuid = await resolveScopeUuid(engine.deps.db, id);
      if (!uuid) return { items: [] };
      const q = request.query as { status?: string; category?: string };
      // scope_id 仅 46% 覆盖；缺失的靠 first_raised_meeting_id ∈ scope 成员会议解析
      const conds: string[] = ["oq.node_status = 'active'", '(scope_id = $1 OR first_raised_meeting_id IN (SELECT meeting_id FROM mn_scope_members WHERE scope_id = $1))'];
      const args: unknown[] = [uuid];
      if (q.status)   { conds.push(`status = $${args.length + 1}`);   args.push(q.status); }
      if (q.category) { conds.push(`category = $${args.length + 1}`); args.push(q.category); }
      const r = await engine.deps.db.query(
        `SELECT oq.id, oq.text, oq.category, oq.status, oq.times_raised,
                oq.first_raised_meeting_id, oq.last_raised_meeting_id,
                oq.owner_person_id, oq.due_at, oq.metadata, oq.created_at,
                p.canonical_name AS owner_name
           FROM mn_open_questions oq
           LEFT JOIN mn_people p ON p.id = oq.owner_person_id
          WHERE ${conds.join(' AND ')}
          ORDER BY oq.times_raised DESC, oq.created_at DESC`,
        args,
      );
      return { items: r.rows };
    });

    fastify.get('/scopes/:id/risks', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      const uuid = await resolveScopeUuid(engine.deps.db, id);
      if (!uuid) return { items: [] };
      const r = await engine.deps.db.query(
        `SELECT id, text, severity, mention_count, heat_score, trend,
                action_taken, metadata, created_at, updated_at
           FROM mn_risks
          -- 注：mn_risks 无 meeting 列（risk 是跨会议聚合的），只能靠 scope_id 绑定，
          -- 无法像 decisions/assumptions/open_questions 那样走成员会议解析。36% 覆盖是硬上限。
          WHERE scope_id = $1 AND node_status = 'active'
          ORDER BY heat_score DESC, mention_count DESC`,
        [uuid],
      );
      return { items: r.rows };
    });

    // Phase 15.11 · AxisMeta · Necessity audit (mn_meeting_necessity)
    fastify.get('/meetings/:id/necessity-audit', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) return null;
      const r = await engine.deps.db.query(
        `SELECT meeting_id, verdict, suggested_duration_min, reasons, computed_at
           FROM mn_meeting_necessity
          WHERE meeting_id = $1`,
        [id],
      );
      if (r.rows.length === 0) return null;
      return r.rows[0];
    });

    // Phase 15.2 · AxisMeta · Decision quality (mn_decision_quality)
    fastify.get('/meetings/:id/decision-quality', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) return null;
      const r = await engine.deps.db.query(
        `SELECT meeting_id, overall, clarity, actionable, traceable, falsifiable, aligned, notes, computed_at
           FROM mn_decision_quality
          WHERE meeting_id = $1`,
        [id],
      );
      if (r.rows.length === 0) return null;
      const row = r.rows[0];
      const notes = (row.notes ?? {}) as Record<string, string>;
      // 转换为前端期望的 { overall, dims: [{id, label, score, note}] } 形态
      const dimMeta: Array<{ id: 'clarity' | 'actionable' | 'traceable' | 'falsifiable' | 'aligned'; label: string }> = [
        { id: 'clarity',     label: '清晰度' },
        { id: 'actionable',  label: '可执行' },
        { id: 'traceable',   label: '可追溯' },
        { id: 'falsifiable', label: '可证伪' },
        { id: 'aligned',     label: '对齐度' },
      ];
      return {
        overall: Number(row.overall ?? 0),
        dims: dimMeta.map(({ id: dimId, label }) => ({
          id: dimId,
          label,
          score: Number(row[dimId] ?? 0),
          note: notes[String(dimId)] ?? '',
        })),
        teamAvg: null,
        computedAt: row.computed_at,
      };
    });

    // Phase 15.12 · AxisPeople · Silence signals (mn_silence_signals)
    fastify.get('/meetings/:id/silence', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) return { items: [] };
      const q = request.query as { personId?: string };
      const conds: string[] = ['s.meeting_id = $1'];
      const args: unknown[] = [id];
      if (q.personId) { conds.push(`s.person_id = $${args.length + 1}`); args.push(q.personId); }
      const r = await engine.deps.db.query(
        `SELECT s.id, s.meeting_id, s.person_id, s.topic_id, s.state,
                s.prior_topics_spoken, s.anomaly_score, s.computed_at,
                p.canonical_name AS person_name
           FROM mn_silence_signals s
           LEFT JOIN mn_people p ON p.id = s.person_id
          WHERE ${conds.join(' AND ')}
          ORDER BY s.anomaly_score DESC`,
        args,
      );
      return { items: r.rows };
    });

    // Phase 15.13 · AxisKnowledge · Biases (mn_cognitive_biases)
    fastify.get('/meetings/:id/biases', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) return { items: [] };
      const r = await engine.deps.db.query(
        `SELECT b.id, b.meeting_id, b.bias_type, b.where_excerpt, b.by_person_id,
                b.severity, b.mitigated, b.mitigation_strategy, b.created_at,
                p.canonical_name AS by_person_name
           FROM mn_cognitive_biases b
           LEFT JOIN mn_people p ON p.id = b.by_person_id
          WHERE b.meeting_id = $1
          ORDER BY CASE b.severity WHEN 'high' THEN 3 WHEN 'med' THEN 2 ELSE 1 END DESC,
                   b.created_at DESC`,
        [id],
      );
      return { items: r.rows };
    });

    // 改动六 · 单场会议「健康度」聚合：quality + necessity + affect + tension 四合一
    // 供 A/B/C 三视图顶部 4 徽章 + d 体检视图（如启用）+ longitudinal?tab=health 单点拉取
    fastify.get('/meetings/:id/health', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) {
        return { quality: null, necessity: null, affect: null, tension: null, deprecated: false };
      }
      const db = engine.deps.db;
      let qR: any, nR: any, aR: any, tR: any;
      try {
      [qR, nR, aR, tR] = await Promise.all([
        db.query(
          `SELECT meeting_id, overall, clarity, actionable, traceable, falsifiable, aligned, notes, computed_at
             FROM mn_decision_quality WHERE meeting_id = $1`,
          [id],
        ),
        db.query(
          `SELECT meeting_id, verdict, suggested_duration_min, reasons, computed_at
             FROM mn_meeting_necessity WHERE meeting_id = $1`,
          [id],
        ),
        db.query(
          `SELECT meeting_id, samples, tension_peaks, insight_points, computed_at
             FROM mn_affect_curve WHERE meeting_id = $1`,
          [id],
        ),
        db.query(
          `SELECT MAX(intensity)::float AS peak, COUNT(*)::int AS count
             FROM mn_tensions WHERE meeting_id = $1`,
          [id],
        ),
      ]);
      } catch (e) {
        request.log.warn({ id, err: e }, 'getMeetingHealth db queries failed → fallback nulls');
        return { quality: null, necessity: null, affect: null, tension: null, deprecated: false };
      }

      // 决策质量：转成前端期望的 { overall, dims[] } 形态（与 /decision-quality 对齐）
      let quality: unknown = null;
      if (qR.rows[0]) {
        const row = qR.rows[0];
        const notes = (row.notes ?? {}) as Record<string, string>;
        const dimMeta = [
          { id: 'clarity',     label: '清晰度' },
          { id: 'actionable',  label: '可执行' },
          { id: 'traceable',   label: '可追溯' },
          { id: 'falsifiable', label: '可证伪' },
          { id: 'aligned',     label: '对齐度' },
        ] as const;
        quality = {
          overall: Number(row.overall ?? 0),
          dims: dimMeta.map(({ id: dimId, label }) => ({
            id: dimId,
            label,
            score: Number((row as Record<string, unknown>)[dimId] ?? 0),
            note: notes[dimId] ?? '',
          })),
          computedAt: row.computed_at,
        };
      }

      // 情绪峰值：从 samples 里取最大 |valence| 与对应 intensity
      // R3-A bugfix: mn_affect_curve.samples 实际字段是 {t_sec, valence, intensity, tag}（DB 长名）
      // 但前端 AffectOverlay 期望 {t, v, i, tag}（短名）—— 这里统一 normalize 成短名后输出，
      // 同时兼容两种来源（旧 seed 短名 / 新 LLM 输出长名）。
      type RawSample = { t?: number; v?: number; i?: number; t_sec?: number; valence?: number; intensity?: number; tag?: string };
      const rawSamples: RawSample[] = Array.isArray(aR.rows[0]?.samples) ? (aR.rows[0].samples as RawSample[]) : [];
      const normSamples = rawSamples.map((s) => ({
        t:   Number(s.t ?? s.t_sec ?? 0) / (s.t !== undefined ? 1 : 60),  // 长名秒 → 分；短名按原样
        v:   Number(s.v ?? s.valence ?? 0),
        i:   Number(s.i ?? s.intensity ?? 0),
        tag: typeof s.tag === 'string' ? s.tag : undefined,
      }));
      let affectPeak: { valence: number; intensity: number; tag?: string } | null = null;
      for (const s of normSamples) {
        if (!affectPeak || Math.abs(s.v) > Math.abs(affectPeak.valence)) {
          affectPeak = { valence: s.v, intensity: s.i, tag: s.tag };
        }
      }

      return {
        quality,
        necessity: nR.rows[0]
          ? {
              verdict: nR.rows[0].verdict,
              suggestedDurationMin: nR.rows[0].suggested_duration_min,
              reasons: nR.rows[0].reasons ?? [],
              computedAt: nR.rows[0].computed_at,
            }
          : null,
        affect: aR.rows[0]
          ? {
              samples: normSamples,  // R3-A bugfix: 输出短名 {t, v, i, tag}
              tensionPeaks: aR.rows[0].tension_peaks ?? null,
              insightPoints: aR.rows[0].insight_points ?? null,
              peak: affectPeak,
              computedAt: aR.rows[0].computed_at,
            }
          : null,
        tension: tR.rows[0]
          ? {
              peakIntensity: Number(tR.rows[0].peak ?? 0),
              count: Number(tR.rows[0].count ?? 0),
            }
          : { peakIntensity: 0, count: 0 },
      };
    });

    // Phase 15.14 · AxisMeta · Emotion curve (mn_affect_curve)
    fastify.get('/meetings/:id/emotion-curve', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) return null;
      const r = await engine.deps.db.query(
        `SELECT meeting_id, samples, tension_peaks, insight_points, computed_at
           FROM mn_affect_curve
          WHERE meeting_id = $1`,
        [id],
      );
      if (r.rows.length === 0) return null;
      return r.rows[0];
    });

    // Phase 15.15 · C.1 · Tensions (mn_tensions + mn_tension_moments)
    fastify.get('/meetings/:id/tensions', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) return { items: [] };
      const r = await engine.deps.db.query(
        `SELECT t.id, t.tension_key, t.between_ids, t.topic, t.intensity, t.summary,
                -- 把 between_ids（mn_people.id UUID）解析成真实姓名数组，顺序与 between_ids 严格一致
                -- （WITH ORDINALITY + ORDER BY，LEFT JOIN 无匹配时占位空串——旧 person 被花名册重建替换后
                --  会悬空，绝不把裸 UUID 当人名返回；前端再兜底成中性占位）
                ARRAY(
                  SELECT COALESCE(p.canonical_name, '')
                    FROM unnest(t.between_ids) WITH ORDINALITY AS u(bid, ord)
                    LEFT JOIN mn_people p ON p.id = u.bid
                   ORDER BY u.ord
                ) AS between_names,
                COALESCE(
                  NULLIF(t.moments, '[]'::jsonb),
                  NULLIF(t.meta->'moments', 'null'::jsonb),
                  COALESCE(
                    json_agg(
                      json_build_object('who', m.person_id::text, 'text', m.quote)
                      ORDER BY m.seq
                    ) FILTER (WHERE m.id IS NOT NULL),
                    '[]'::json
                  )::jsonb
                ) AS moments
           FROM mn_tensions t
           LEFT JOIN mn_tension_moments m ON m.tension_id = t.id
          WHERE t.meeting_id = $1
          GROUP BY t.id
          ORDER BY t.intensity DESC`,
        [id],
      );
      return { items: r.rows };
    });

    // 会议级 person-id → 姓名 解析器：把该会议所有轴行里出现的 person UUID
    // （张力 between_ids ∪ 共识 supported_by ∪ 共识分歧 by_ids）汇总，JOIN mn_people
    // 取 canonical_name。悬空 id（花名册重建后已不在 mn_people）自然落不进结果 → 前端兜底。
    // 三视图统一消费此 map 给 P() 补种，UUID 才解析得出「说话人N」，不再退成裸 id / 泛「参会人」。
    fastify.get('/meetings/:id/person-names', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) return { map: {} };
      // 候选 person UUID 来自两处：
      //  (1) 轴表数组列 between_ids / supported_by / by_ids；
      //  (2) metadata.analysis JSON —— A 视图直接读它，focusMap/newCognition/crossView 等段里的
      //      人物 UUID 不在轴表里，必须一并收集，否则前端解析不出而被兜底成泛「参会人」。
      // 两处 union 后一次性 JOIN mn_people；非人物 UUID（会议 id / 条目 id）JOIN 不上，自然丢弃。
      const candidates = new Set<string>();
      const axis = await engine.deps.db.query(
        `SELECT DISTINCT unnest(between_ids)::text AS pid FROM mn_tensions WHERE meeting_id = $1
         UNION SELECT DISTINCT unnest(supported_by)::text FROM mn_consensus_items WHERE meeting_id = $1
         UNION SELECT DISTINCT unnest(s.by_ids)::text
           FROM mn_consensus_sides s JOIN mn_consensus_items ci ON ci.id = s.item_id
          WHERE ci.meeting_id = $1`,
        [id],
      );
      for (const row of axis.rows as Array<{ pid: string | null }>) if (row.pid) candidates.add(row.pid.toLowerCase());
      const anRes = await engine.deps.db.query(`SELECT metadata->'analysis' AS an FROM assets WHERE id::text = $1`, [id]);
      const anRaw = anRes.rows[0]?.an ? JSON.stringify(anRes.rows[0].an) : '';
      const UUID_G = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
      for (const m of anRaw.matchAll(UUID_G)) candidates.add(m[0].toLowerCase());
      const ids = [...candidates];
      const map: Record<string, string> = {};
      if (ids.length === 0) return { map };
      const r = await engine.deps.db.query(
        `SELECT id::text AS id, canonical_name AS name FROM mn_people WHERE id::text = ANY($1::text[])`,
        [ids],
      );
      for (const row of r.rows as Array<{ id: string; name: string }>) {
        if (row.name) map[row.id] = row.name;
      }
      return { map };
    });

    // Phase 15.10 · AxisKnowledge · Judgments (mn_judgments) + Mental Model Hit Rate (mn_mental_model_hit_stats)
    fastify.get('/scopes/:id/judgments', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      const uuid = await resolveScopeUuid(engine.deps.db, id);
      if (!uuid) return { items: [] };
      // judgments 本身无 scope_id 字段；通过 linked_meeting_ids ∩ scope bindings 筛
      const r = await engine.deps.db.query(
        `SELECT j.id, j.text, j.abstracted_from_meeting_id, j.author_person_id,
                j.domain, j.generality_score, j.reuse_count, j.linked_meeting_ids,
                j.created_at, j.updated_at,
                p.canonical_name AS author_name
           FROM mn_judgments j
           LEFT JOIN mn_people p ON p.id = j.author_person_id
          WHERE j.node_status = 'active'
            AND (j.linked_meeting_ids && ARRAY(
                  SELECT meeting_id::uuid FROM mn_scope_members WHERE scope_id = $1
                )
             OR j.abstracted_from_meeting_id IN (
                  SELECT meeting_id::uuid FROM mn_scope_members WHERE scope_id = $1
                ))
          ORDER BY j.reuse_count DESC, j.generality_score DESC`,
                [uuid],
      );
      return { items: r.rows };
    });

    fastify.get('/scopes/:id/mental-models/hit-rate', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      const uuid = await resolveScopeUuid(engine.deps.db, id);
      if (!uuid) return { items: [] };
      // 质量v2 Phase 3 · 改读 mn_model_hitrates(window='6m')，对齐前端「6 个月命中率校准」标签。
      // 旧逻辑读 mn_mental_model_hit_stats（all-time + 30d 趋势），与"6 个月"标签错配。
      // 字段映射：total_invocations→invocations, correct_count→hits；trend_30d 在 6m 表无列，置 null；
      // flag 在 handler 内按 hit_rate 派生（priority/downweight/unused/neutral）。
      const r = await engine.deps.db.query(
        `SELECT id, model_name,
                total_invocations AS invocations,
                correct_count     AS hits,
                hit_rate,
                NULL::numeric     AS trend_30d,
                computed_at
           FROM mn_model_hitrates
          WHERE COALESCE(scope_id::text,'') = COALESCE($1::text,'')
            AND window_label = '6m'
          ORDER BY hit_rate DESC NULLS LAST, total_invocations DESC NULLS LAST`,
        [uuid],
      );
      const items = r.rows.map((row: any) => {
        const inv = Number(row.invocations) || 0;
        const hr = Number(row.hit_rate) || 0;
        let flag: 'priority' | 'downweight' | 'unused' | 'neutral' = 'neutral';
        if (inv === 0) flag = 'unused';
        else if (hr >= 0.8) flag = 'priority';
        else if (hr < 0.65) flag = 'downweight';
        return { ...row, flag };
      });
      return { items };
    });

    // 质量v2 Phase 1 · 4 条 sub-dim 只读路由 — 物理表已写但前端 Pending 占位
    // 共识轨迹 (knowledge/consensus_track)
    fastify.get('/scopes/:id/consensus-tracks', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      const uuid = await resolveScopeUuid(engine.deps.db, id);
      if (!uuid) return { items: [] };
      const r = await engine.deps.db.query(
        `SELECT id, topic, meeting_id, consensus_score, divergence_persons,
                dominant_view, evidence_refs, created_at
           FROM mn_consensus_tracks
          WHERE scope_id = $1
          ORDER BY created_at DESC, consensus_score DESC NULLS LAST
          LIMIT 200`,
        [uuid],
      );
      return { items: r.rows };
    });

    // 概念漂移 (knowledge/concept_drift)
    fastify.get('/scopes/:id/concept-drifts', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      const uuid = await resolveScopeUuid(engine.deps.db, id);
      if (!uuid) return { items: [] };
      const r = await engine.deps.db.query(
        `SELECT id, term, definition_at_meeting, drift_severity,
                first_observed_at, last_observed_at, updated_at
           FROM mn_concept_drifts
          WHERE scope_id = $1
          ORDER BY last_observed_at DESC NULLS LAST`,
        [uuid],
      );
      return { items: r.rows };
    });

    // 议题谱系 (knowledge/topic_lineage)
    fastify.get('/scopes/:id/topic-lineage', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      const uuid = await resolveScopeUuid(engine.deps.db, id);
      if (!uuid) return { items: [] };
      const r = await engine.deps.db.query(
        `SELECT id, topic, birth_meeting_id, health_state, last_active_at,
                lineage_chain, mention_count, updated_at
           FROM mn_topic_lineage
          WHERE scope_id = $1
          ORDER BY last_active_at DESC NULLS LAST, mention_count DESC`,
        [uuid],
      );
      return { items: r.rows };
    });

    // 外脑批注 (knowledge/external_experts) — 库级表，按 scope 的 meetings 交集筛
    // cited_in_meetings 是对象数组，每元素含 { meeting_id, by_person_id, citation_text }
    fastify.get('/scopes/:id/external-experts', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      const uuid = await resolveScopeUuid(engine.deps.db, id);
      if (!uuid) return { items: [] };
      const r = await engine.deps.db.query(
        `SELECT ee.id, ee.name, ee.domain, ee.cited_in_meetings,
                ee.cite_count, ee.accuracy_score, ee.expert_source_url, ee.updated_at
           FROM mn_external_experts ee
          WHERE EXISTS (
            SELECT 1
              FROM jsonb_array_elements(ee.cited_in_meetings) AS x(elem)
              JOIN mn_scope_members sm ON sm.meeting_id::text = (x.elem->>'meeting_id')
             WHERE sm.scope_id = $1
          )
          ORDER BY ee.cite_count DESC NULLS LAST, ee.accuracy_score DESC NULLS LAST`,
        [uuid],
      );
      return { items: r.rows };
    });

    // Phase 15.9 · AxisPeople · Commitments (mn_commitments)
    fastify.get('/scopes/:id/commitments', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      try {
        const uuid = await resolveScopeUuid(engine.deps.db, id);
        if (!uuid) return { items: [] };
        const q = request.query as { personId?: string; state?: string };
        const conds: string[] = [
          `c.meeting_id IN (SELECT meeting_id::uuid FROM mn_scope_members WHERE scope_id = $1)`,
          `c.node_status = 'active'`,
        ];
        const args: unknown[] = [uuid];
        if (q.personId) { conds.push(`c.person_id = $${args.length + 1}`); args.push(q.personId); }
        if (q.state)    { conds.push(`c.state = $${args.length + 1}`);     args.push(q.state); }
        const r = await engine.deps.db.query(
          `SELECT c.id, c.meeting_id, c.person_id, c.text, c.due_at,
                c.state, c.progress, c.evidence_refs, c.created_at, c.updated_at,
                p.canonical_name AS person_name
           FROM mn_commitments c
           LEFT JOIN mn_people p ON p.id = c.person_id
          WHERE ${conds.join(' AND ')}
          ORDER BY c.created_at DESC`,
          args,
        );
        return { items: r.rows };
      } catch (error) {
        if (isConnectionError(error)) {
          request.log.warn({ scopeId: id, err: error }, 'commitments degraded: database unavailable');
          return { items: [] };
        }
        throw error;
      }
    });

    // Provenance chain · 从一个 decision 往回追 N 层 based_on_ids
    fastify.get('/scopes/:id/provenance', { preHandler: authenticate }, async (request) => {
      const { id } = request.params as { id: string };
      const uuid = await resolveScopeUuid(engine.deps.db, id);
      if (!uuid) return { items: [], chain: [] };
      const q = request.query as { decisionId?: string; depth?: string };
      if (!q.decisionId) return { items: [], chain: [] };
      const maxDepth = Math.min(20, Math.max(1, parseInt(q.depth ?? '6', 10)));
      const r = await engine.deps.db.query(
        `WITH RECURSIVE chain AS (
           SELECT d.id, d.title, d.meeting_id, d.based_on_ids, d.proposer_person_id,
                  d.confidence, d.created_at, 0 AS depth
             FROM mn_decisions d
            WHERE d.id = $1 AND d.scope_id = $2
           UNION ALL
           SELECT d2.id, d2.title, d2.meeting_id, d2.based_on_ids, d2.proposer_person_id,
                  d2.confidence, d2.created_at, c.depth + 1
             FROM mn_decisions d2
             JOIN chain c ON d2.id = ANY(c.based_on_ids)
            WHERE c.depth < $3 AND d2.node_status = 'active'
         )
         SELECT DISTINCT ON (id) id, title, meeting_id, based_on_ids, proposer_person_id,
                confidence, created_at, depth
           FROM chain
          ORDER BY id, depth`,
        [q.decisionId, uuid, maxDepth],
      );
      return { decisionId: q.decisionId, chain: r.rows };
    });

    // --------------------------------------------------------
    // Schedules (Phase 15.7) — cron 配置 · GenerationCenter · ScheduleView
    // --------------------------------------------------------
    fastify.get('/schedules', { preHandler: authenticate }, async (request) => {
      const q = request.query as { scopeId?: string; scopeKind?: string; axis?: string };
      const conds: string[] = [];
      const args: unknown[] = [];
      const wsId = currentWorkspaceId(request);
      if (wsId) {
        args.push(wsId);
        conds.push(`(workspace_id = $${args.length} OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))`);
      }
      if (q.scopeKind) { args.push(q.scopeKind); conds.push(`scope_kind = $${args.length}`); }
      if (q.scopeId && UUID_RE.test(q.scopeId)) { args.push(q.scopeId); conds.push(`scope_id = $${args.length}`); }
      if (q.axis) { args.push(q.axis); conds.push(`axis = $${args.length}`); }
      const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
      const r = await engine.deps.db.query(
        `SELECT id, name, cron, on_state AS on, scope_kind AS "scopeKind", scope_id AS "scopeId",
                axis, preset, next_run_at AS next, last_run_at AS "lastRunAt", last_run_id AS "lastRunId",
                created_at AS "createdAt", updated_at AS "updatedAt"
           FROM mn_schedules ${where}
          ORDER BY created_at DESC`,
        args,
      );
      return { items: r.rows };
    });

    fastify.post('/schedules', { preHandler: authenticate }, async (request, reply) => {
      const body = request.body as {
        name?: string; cron?: string; scopeKind?: string; scopeId?: string;
        axis?: string; preset?: string; on?: boolean;
      };
      if (!body?.name || !body.name.trim()) {
        reply.status(400);
        return { error: 'Bad Request', message: 'name is required' };
      }
      const scopeId = body.scopeId && UUID_RE.test(body.scopeId) ? body.scopeId : null;
      const wsId = currentWorkspaceId(request);
      const r = wsId
        ? await engine.deps.db.query(
            `INSERT INTO mn_schedules (name, cron, on_state, scope_kind, scope_id, axis, preset, workspace_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING id`,
            [
              body.name.trim(),
              body.cron ?? null,
              body.on !== false,
              body.scopeKind ?? null,
              scopeId,
              body.axis ?? null,
              body.preset ?? 'standard',
              wsId,
            ],
          )
        : await engine.deps.db.query(
            `INSERT INTO mn_schedules (name, cron, on_state, scope_kind, scope_id, axis, preset)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING id`,
            [
              body.name.trim(),
              body.cron ?? null,
              body.on !== false,
              body.scopeKind ?? null,
              scopeId,
              body.axis ?? null,
              body.preset ?? 'standard',
            ],
          );
      return { id: r.rows[0].id, ok: true };
    });

    fastify.put('/schedules/:id', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
      const body = request.body as Record<string, unknown>;
      const cols: string[] = [];
      const args: unknown[] = [];
      const allowed: Record<string, string> = {
        name: 'name', cron: 'cron', on: 'on_state', scopeKind: 'scope_kind',
        scopeId: 'scope_id', axis: 'axis', preset: 'preset',
      };
      for (const [k, dbCol] of Object.entries(allowed)) {
        if (k in body) {
          let v = body[k];
          if (k === 'scopeId' && typeof v === 'string' && !UUID_RE.test(v)) v = null;
          args.push(v);
          cols.push(`${dbCol} = $${args.length}`);
        }
      }
      if (cols.length === 0) return { ok: true };
      cols.push('updated_at = NOW()');
      args.push(id);
      const r = await engine.deps.db.query(
        `UPDATE mn_schedules SET ${cols.join(', ')} WHERE id = $${args.length} RETURNING id`,
        args,
      );
      if ((r as any).rowCount === 0) { reply.status(404); return { error: 'Not Found' }; }
      return { ok: true };
    });

    fastify.delete('/schedules/:id', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
      const r = await engine.deps.db.query(
        `DELETE FROM mn_schedules WHERE id = $1`,
        [id],
      );
      if ((r as any).rowCount === 0) { reply.status(404); return { error: 'Not Found' }; }
      return { ok: true };
    });

    // --------------------------------------------------------
    // Runs (PR4)
    // --------------------------------------------------------
    fastify.post('/runs', { preHandler: authenticate }, async (request, reply) => {
      const body = request.body as any;
      if (!body?.scope || !body?.axis) {
        reply.status(400);
        return { error: 'Bad Request', message: 'scope and axis are required' };
      }
      let scope = body.scope as { kind?: string; id?: string };
      const allowedKinds = new Set(['library', 'project', 'client', 'topic', 'meeting']);
      if (scope?.kind === 'scope' && scope?.id) {
        const r = await engine.deps.db.query(
          `SELECT id, kind
             FROM mn_scopes
            WHERE id::text = $1::text OR slug::text = $1::text
            LIMIT 1`,
          [scope.id],
        );
        if (r.rows[0]) {
          scope = { kind: r.rows[0].kind, id: r.rows[0].id };
        } else {
          reply.status(400);
          return { error: 'Bad Request', message: `unknown scope: ${scope.id}` };
        }
      } else if (
        scope?.id
        && scope.kind
        && ['project', 'client', 'topic'].includes(scope.kind)
        && !UUID_RE.test(scope.id)
      ) {
        const uuid = await resolveScopeUuid(engine.deps.db, scope.id);
        if (uuid) {
          scope = { ...scope, id: uuid };
        } else {
          reply.status(400);
          return { error: 'Bad Request', message: `unknown scope: ${scope.id}` };
        }
      }
      if (!scope?.kind || !allowedKinds.has(scope.kind)) {
        reply.status(400);
        return { error: 'Bad Request', message: `invalid scope kind: ${scope?.kind ?? 'unknown'}` };
      }
      const normalizedScope: { kind: string; id?: string } = { kind: scope.kind, id: scope.id };

      // ============================================================
      // P1 前置闸门：拦下 silent-succeeded 空跑（详情见 docs/plans/P1-precheck-gates.md）
      // ============================================================

      // Gate 1: project / client / topic 必须传 scope.id（meeting/library 例外）
      if (['project', 'client', 'topic'].includes(scope.kind) && !scope.id) {
        reply.status(400);
        return {
          error: 'Bad Request',
          code: 'SCOPE_ID_REQUIRED',
          message: `scope.id required for kind=${scope.kind}; otherwise we can't resolve which meetings to compute over`,
        };
      }

      // Gate 4: subDims 必须能映射到 computer（避免短 id 跑成 silent-succeeded 0 行）
      if (Array.isArray(body.subDims) && body.subDims.length > 0 && body.axis !== 'all') {
        const validSubDims = AXIS_SUBDIMS[body.axis] ?? [];
        const invalid = body.subDims.filter((sd: unknown) => typeof sd !== 'string' || !validSubDims.includes(sd as string));
        if (invalid.length > 0) {
          reply.status(400);
          return {
            error: 'Bad Request',
            code: 'UNKNOWN_SUBDIMS',
            message: `subDims 含未注册项: ${invalid.join(', ')}. 合法值: ${validSubDims.join(', ')}.`,
            detail: { invalid, valid: validSubDims },
          };
        }
      }

      // Gate 2: 解析 scope 下的 meetings；project/client/topic 为 0 则拒
      const meetingIds = await collectMeetingsInScope(engine.deps.db, normalizedScope);
      if (meetingIds.length === 0 && scope.kind !== 'library') {
        reply.status(400);
        return {
          error: 'Bad Request',
          code: 'EMPTY_SCOPE',
          message: '该 scope 下没有任何会议绑定。请先到会议库绑定会议。',
        };
      }

      // Gate 3: transcript 总字数充足（library/project/meeting 都校验）
      // 跳过的场景：scope.kind=library 但全库为空（不太可能，且让用户能跑空 library 触发清理）
      if (meetingIds.length > 0) {
        // F5 修：原 SQL 用 `id = ANY($1::text[])`，把 text[] 跟 UUID 列比，
        // PG 不隐式 cast 导致始终 0 命中，所有有内容的会议都被错判为 "0 字符"。
        // 改成 id::text 比对，跟 collectMeetingsInScope 返回的 string[] 对齐。
        const sumLen = await engine.deps.db.query(
          `SELECT COALESCE(SUM(LENGTH(content)), 0)::int AS total
             FROM assets WHERE id::text = ANY($1::text[])`,
          [meetingIds],
        );
        const totalChars = sumLen.rows[0]?.total ?? 0;
        if (totalChars < getMinTranscriptChars()) {
          reply.status(400);
          return {
            error: 'Bad Request',
            code: 'INSUFFICIENT_TRANSCRIPT',
            message: `scope 下 ${meetingIds.length} 场会议 transcript 共 ${totalChars} 字符，不足 ${getMinTranscriptChars()}。请先上传完整文本到 assets.content（或调小 MN_MIN_TRANSCRIPT_CHARS）。`,
            detail: { totalChars, meetingCount: meetingIds.length, requiredMin: getMinTranscriptChars() },
          };
        }
      }

      // 校验 expertRoles：仅保留 people / projects / knowledge 三个角色 + 字符串 id
      let expertRoles: { people?: string[]; projects?: string[]; knowledge?: string[] } | undefined;
      if (body.expertRoles && typeof body.expertRoles === 'object') {
        const allowedRoles = ['people', 'projects', 'knowledge'] as const;
        const cleaned: Record<string, string[]> = {};
        for (const role of allowedRoles) {
          const ids = (body.expertRoles as any)[role];
          if (Array.isArray(ids)) {
            const filtered = ids.filter((x: unknown) => typeof x === 'string' && x.length > 0);
            if (filtered.length > 0) cleaned[role] = filtered;
          }
        }
        if (Object.keys(cleaned).length > 0) expertRoles = cleaned;
      }

      // mode：默认 'multi-axis'；接受 'multi-axis' / 'claude-cli' / 'api-oneshot'
      const mode: RunMode = parseRunMode(body.mode);

      const r = await engine.enqueueRun({
        scope: scope as any,
        axis: body.axis,
        subDims: body.subDims,
        preset: body.preset,
        strategy: body.strategy,
        triggeredBy: body.triggeredBy,
        parentRunId: body.parentRunId,
        mode,
        provider: typeof body.provider === 'string' ? body.provider : undefined,
        model: typeof body.model === 'string' ? body.model : undefined,
        stage: body.stage === 'L1_meeting' || body.stage === 'L2_aggregate' ? body.stage : undefined,
        dependsOn: Array.isArray(body.dependsOn) ? body.dependsOn.filter((x: unknown) => typeof x === 'string') : undefined,
        triggerMeetingId: typeof body.triggerMeetingId === 'string' ? body.triggerMeetingId : undefined,
        expertRoles,
        workspaceId: currentWorkspaceId(request) ?? undefined,
      });
      if (!r.ok) reply.status(400);
      return r;
    });

    fastify.get('/runs', { preHandler: authenticate }, async (request) => {
      const q = request.query as any;
      // F5 · 修：之前 `q.scopeId ?? null` 把没传 scopeId 的请求强制变成 null，
      // engine.list 又把 scopeId=null 解释成"只看 library scope (scope_id IS NULL)"，
      // 导致 GenerationCenter 不传 scopeId 时看不到 project/meeting scope 的 running/queued。
      // 现改成不传就 undefined，engine 不加 scope_id 过滤。
      try {
        const items = await engine.listRuns({
          scopeKind: q.scopeKind,
          scopeId: q.scopeId,
          axis: q.axis,
          module: q.module,
          state: q.state,
          limit: q.limit ? parseInt(q.limit, 10) : undefined,
          workspaceId: currentWorkspaceId(request) ?? undefined,
        });
        return { items };
      } catch (e) {
        request.log.warn({ err: e }, 'listRuns degraded: database unavailable');
        return { items: [] };
      }
    });

    /**
     * F4 · GET /runs/_diagnostics —— 运维诊断快照
     *   - workerId（本进程）
     *   - in-memory queue 状态（pending / running / concurrency）
     *   - 24h DB state 分布
     *   - 当前 running runs（含 worker_id + heartbeat 年龄）
     *   - 滞留 5 min 以上的 queued runs（应被 reaper 自动 recover）
     *
     * 必须在 /runs/:id 之前注册，否则 _diagnostics 会被当成 id 路由到 getRun → 404 / 500
     */

    /**
     * GET /runs/:id/stream — SSE 实时推送 oneshot 生成进度
     * 客户端用 fetch + ReadableStream 连接（支持自定义 X-API-Key header）。
     * 事件类型：progress { tokensSoFar, ratio, message }  |  terminal { state }  |  heartbeat {}
     * 必须在 /runs/:id 之前注册。
     */
    fastify.get('/runs/:id/stream', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const raw = reply.raw;

      raw.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      raw.setHeader('Cache-Control', 'no-cache');
      raw.setHeader('Connection', 'keep-alive');
      raw.setHeader('X-Accel-Buffering', 'no');
      raw.flushHeaders();

      const send = (event: string, data: unknown) => {
        if (!raw.writableEnded) {
          raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        }
      };

      send('heartbeat', { ts: Date.now() });
      const heartbeat = setInterval(() => send('heartbeat', { ts: Date.now() }), 15_000);

      const onProgress = (data: unknown) => send('progress', data);
      const onTerminal = (data: unknown) => {
        send('terminal', data);
        if (!raw.writableEnded) raw.end();
      };

      subscribe(id, 'progress', onProgress);
      subscribe(id, 'terminal', onTerminal);

      const cleanup = () => {
        clearInterval(heartbeat);
        unsubscribe(id, 'progress', onProgress);
        unsubscribe(id, 'terminal', onTerminal);
      };

      raw.on('close', cleanup);
      raw.on('error', cleanup);

      // 保持连接直到客户端断开
      await new Promise<void>((resolve) => raw.on('close', resolve));
    });

    fastify.get('/runs/_diagnostics', { preHandler: authenticate }, async () => {
      return engine.getRunDiagnostics();
    });

    /**
     * Fix-① · POST /runs/_admin/reap-orphans —— 手动清理"从未起步"的孤儿 run
     *
     * 触发场景：API 进程在 dispatchPlan 写完后、第一次 LLM 调用前重启 →
     *   mn_runs 里残留 state='running' last_heartbeat_at IS NULL，前端永远轮 progressPct 不变。
     * 默认条件 staleMin=2min；运行中的健康 run 早就 heartbeat 落库，不会被误杀。
     * 必须 super_admin（防止前端用户误操作清空全公司任务）。
     * 必须在 /runs/:id 之前注册。
     */
    fastify.post('/runs/_admin/reap-orphans', { preHandler: requireSuperAdmin }, async (request) => {
      const body = (request.body ?? {}) as { staleMin?: number };
      const staleMin = typeof body.staleMin === 'number' && body.staleMin >= 0 ? body.staleMin : 2;
      const result = await engine.reapOrphans({ staleMin });
      return { success: true, staleMin, ...result };
    });

    /**
     * Hot reload of api/config/run-routing.json — clears the rateLimiter bucket
     * cache + cached config so the next provider call reads fresh values from disk.
     *
     * 用途：运维改 providers.<name>.rps（火山账号涨配额、新增 provider）或
     * axis_recompute.* 配置后免重启 worker 即生效。
     *
     * 当前 in-flight 的 LLM 调用不受影响；下一波 acquire() 走新 bucket。
     */
    fastify.post('/runs/_admin/reload-routing-config', { preHandler: requireSuperAdmin }, async () => {
      // 动态 import 避开顶层环依赖
      const { reloadRateLimiterConfig } = await import('../../providers/rateLimiter.js');
      const r = reloadRateLimiterConfig();
      return { success: true, ...r, reloadedAt: new Date().toISOString() };
    });

    fastify.get('/runs/:id', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      // Reject non-UUID IDs immediately (e.g. truncated display strings like "c429fe8f")
      if (!UUID_RE.test(id)) {
        reply.status(404);
        return { error: 'Not Found', message: 'Invalid run id format' };
      }
      try {
        const r = await engine.getRun(id);
        if (!r) { reply.status(404); return { error: 'Not Found' }; }
        return r;
      } catch (error) {
        if (isConnectionError(error)) {
          reply.status(503);
          return { error: 'Service Unavailable', message: 'database temporarily unavailable, please retry' };
        }
        throw error;
      }
    });

    fastify.get('/runs/:id/staged-report', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_RE.test(id)) {
        reply.status(404);
        return { error: 'Not Found', message: 'Invalid run id format' };
      }
      try {
        const run = await engine.getRun(id);
        if (!run) { reply.status(404); return { error: 'Not Found' }; }
        return {
          runId: run.id,
          mode: parseRunMode(run.metadata?.mode),
          status: run.state,
          startedAt: run.startedAt ?? null,
          finishedAt: run.finishedAt ?? null,
          staged: run.metadata?.staged ?? null,
        };
      } catch (error) {
        if (isConnectionError(error)) {
          reply.status(503);
          return { error: 'Service Unavailable', message: 'database temporarily unavailable, please retry' };
        }
        throw error;
      }
    });

    fastify.post('/runs/:id/cancel', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const ok = await engine.cancelRun(id);
      if (!ok) { reply.status(404); return { error: 'Not Found', message: 'run not cancellable' }; }
      return { success: true };
    });

    // Opt-9 (O9): 续传 failed/cancelled run。从 metadata.checkpoint.axisIdx 续跑，
    // 已完成的 axis 不会重做（避免 23 分钟的 run 全重）。
    // Step 4 后：oneshot 模式也可走这条路 — runOneshotMode 启动时若发现
    //   metadata.resumable=true && metadata.oneshotRaw 存在，会把 raw 拼成"续跑指引"
    //   塞到 prompt 末尾让 LLM 接着写。
    fastify.post('/runs/:id/resume', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const r = await engine.resumeRun(id);
      if (!r.ok) {
        const isNotFound = r.reason === 'not-found';
        reply.status(isNotFound ? 404 : 409);
        return {
          error: isNotFound ? 'Not Found' : 'Conflict',
          message: r.reason ?? 'resume failed',
        };
      }
      return { success: true };
    });

    // Step 5 · 兜底：从 failed run 的 metadata.oneshotRaw best-effort 截断解析
    //   适用场景：LLM provider 已停服/欠费、resume 也跑不动时，至少把上一代生成
    //   到一半的 16 轴里完成的几轴 salvage 出来给前端展示。
    //   不做副作用 —— 只返回 partial JSON，不写业务表，不改 mn_runs.state。
    fastify.get('/runs/:id/salvage-oneshot-raw', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      try {
        const r = await engine.deps.db.query(
          `SELECT
             state,
             (metadata->>'oneshotRaw')                   AS raw,
             COALESCE((metadata->>'oneshotRawTokens')::int, 0) AS tokens,
             COALESCE((metadata->>'oneshotRawBytes')::int,  0) AS bytes,
             (metadata->>'oneshotRawAt')                 AS raw_at,
             COALESCE((metadata->>'oneshotRawTruncated')::boolean, false) AS truncated
           FROM mn_runs WHERE id = $1`,
          [id],
        );
        const row = r.rows[0] as {
          state?: string; raw?: string | null; tokens?: number; bytes?: number;
          raw_at?: string | null; truncated?: boolean;
        } | undefined;
        if (!row) { reply.status(404); return { error: 'Not Found' }; }
        if (!row.raw) {
          reply.status(409);
          return { error: 'Conflict', message: 'no oneshotRaw on this run', state: row.state };
        }
        const result = salvageTruncatedJson(row.raw);
        if (!result.ok) {
          reply.status(422);
          return {
            error: 'Unprocessable',
            message: result.reason,
            meta: { rawTokens: row.tokens, rawBytes: row.bytes, rawAt: row.raw_at, rawTruncated: row.truncated },
          };
        }
        const topKeys = result.value && typeof result.value === 'object'
          ? Object.keys(result.value)
          : [];
        // axes 子键：让前端立刻知道哪些轴已经成形
        const axisKeys = result.value?.axes && typeof result.value.axes === 'object'
          ? Object.keys(result.value.axes)
          : [];
        return {
          ok: true,
          salvaged: result.salvaged,
          partial: result.value,
          stats: {
            topKeys,
            axisKeys,
            safePoints: result.safePoints,
            usedBytes: result.usedAt,
            rawBytes: row.bytes,
            rawTokens: row.tokens,
            rawAt: row.raw_at,
            rawTruncated: row.truncated,
            runState: row.state,
          },
        };
      } catch (e) {
        if (isConnectionError(e)) {
          reply.status(503);
          return { error: 'Service Unavailable', message: 'database temporarily unavailable, please retry' };
        }
        throw e;
      }
    });

    // --------------------------------------------------------
    // Versions (PR4)
    // --------------------------------------------------------

    /**
     * POST /versions —— 主动写入一份 axis 快照到 mn_axis_versions（"临时版本/备份"）
     *
     * 主要用途：AxisRegeneratePanel 在弹出危险确认弹窗时，先调本路由把当前 scope×axis 数据
     * 快照成 vN，让用户在勾选确认+输入"重算"+点继续之前能看到具体版本号。
     *
     * 与 runEngine 的 post-run 快照（runEngine.ts L869-878）独立共存：那个是 LLM 跑完后写，
     * 本路由是 LLM 跑之前手动写。两者都通过 mn_runs FK 锚定 — 本路由插一行
     * triggered_by='manual' + metadata.kind='manual_snapshot' 的占位 run。
     */
    fastify.post('/versions', { preHandler: authenticate }, async (request, reply) => {
      const body = request.body as {
        scopeKind?: string;
        scopeId?: string | null;
        axis?: string;
        label?: string;
      };

      // 1. 校验
      const allowedScopeKinds = new Set(['library', 'project', 'client', 'topic', 'meeting']);
      const allowedAxes = new Set(['people', 'projects', 'knowledge', 'meta', 'longitudinal', 'all']);
      if (!body?.scopeKind || !allowedScopeKinds.has(body.scopeKind)) {
        reply.status(400);
        return { error: 'Bad Request', message: `invalid scopeKind: ${body?.scopeKind}` };
      }
      if (!body?.axis || !allowedAxes.has(body.axis)) {
        reply.status(400);
        return { error: 'Bad Request', message: `invalid axis: ${body?.axis}` };
      }
      const scopeKind = body.scopeKind as 'library' | 'project' | 'client' | 'topic' | 'meeting';
      const axis = body.axis as 'people' | 'projects' | 'knowledge' | 'meta' | 'longitudinal' | 'all';

      // scopeId: library 时为 null；其它 kind 必填，slug 走 resolveScopeUuid
      let scopeId: string | null = null;
      if (scopeKind === 'library') {
        scopeId = null;
      } else if (scopeKind === 'meeting') {
        if (!body.scopeId) { reply.status(400); return { error: 'Bad Request', message: 'scopeId required for kind=meeting' }; }
        scopeId = body.scopeId; // assets.id 是 varchar，直接用
      } else {
        if (!body.scopeId) { reply.status(400); return { error: 'Bad Request', message: `scopeId required for kind=${scopeKind}` }; }
        const uuid = UUID_RE.test(body.scopeId)
          ? body.scopeId
          : await resolveScopeUuid(engine.deps.db, body.scopeId);
        if (!uuid) { reply.status(400); return { error: 'Bad Request', message: `unknown scope: ${body.scopeId}` }; }
        scopeId = uuid;
      }

      // 2. 列出涉及的 meeting ids
      let meetingIds: string[] = [];
      if (scopeKind === 'meeting') {
        meetingIds = [scopeId as string];
      } else if (scopeKind === 'library') {
        const r = await engine.deps.db.query(
          `SELECT id FROM assets
            WHERE type = 'meeting_note' OR type = 'meeting_minutes' OR (metadata ? 'meeting_kind')
            ORDER BY created_at DESC`,
        );
        meetingIds = r.rows.map((row: any) => String(row.id));
      } else {
        // project / client / topic：通过 mn_scope_members
        const r = await engine.deps.db.query(
          `SELECT meeting_id::text AS meeting_id FROM mn_scope_members WHERE scope_id = $1`,
          [scopeId],
        );
        meetingIds = r.rows.map((row: any) => row.meeting_id);
      }

      // 3. 聚合 axis 数据 —— 形状必须是 { [axis]: { [subDim]: [...] } } 才能让
      //    versionStore.computeDiff 的 flatten（versionStore.ts:154-170）正确比对
      const axisesToCapture = axis === 'all'
        ? ['people', 'projects', 'knowledge', 'meta'] as const
        : [axis] as const;

      // P3 snapshot v1：数组项加 __meeting_id 让 restore 知道每条 row 该写回哪场会议
      const captureOne = (axisName: string, perMeetingAxes: Array<Record<string, any>>) => {
        const axisBlocks = perMeetingAxes.map((m) => m?.[axisName] ?? {});
        if (axisBlocks.length === 0) return {};
        // 收集所有 subDim key 的并集
        const subDimKeys = new Set<string>();
        for (const b of axisBlocks) for (const k of Object.keys(b)) subDimKeys.add(k);
        const out: Record<string, any> = {};
        for (const key of subDimKeys) {
          const samples = axisBlocks.map((b) => b[key]).filter((v) => v !== undefined && v !== null);
          if (samples.length === 0) { out[key] = []; continue; }
          // 数组型 subDim（commitments, decisions, ...）：concat 所有 meeting；每条 row 加 __meeting_id
          if (Array.isArray(samples[0])) {
            const tagged: any[] = [];
            axisBlocks.forEach((b, i) => {
              const arr = b[key];
              if (Array.isArray(arr)) {
                for (const item of arr) tagged.push({ __meeting_id: meetingIds[i], ...item });
              }
            });
            out[key] = tagged;
          } else {
            // 单例对象（evidence_grades / decision_quality / meeting_necessity / affect_curve）
            // → 多 meeting 时按 meeting_id 索引保留
            if (axisBlocks.length === 1) {
              out[key] = samples[0];
            } else {
              const map: Record<string, any> = {};
              axisBlocks.forEach((b, i) => { if (b[key] !== undefined && b[key] !== null) map[meetingIds[i]] = b[key]; });
              out[key] = map;
            }
          }
        }
        return out;
      };

      let capturedData: Record<string, any> = {};
      let captureFailed: { meetingId: string; message: string } | null = null;
      try {
        const perMeeting: Array<Record<string, any>> = [];
        for (const mid of meetingIds) {
          try {
            perMeeting.push(await engine.getMeetingAxes(mid));
          } catch (e) {
            captureFailed = { meetingId: mid, message: (e as Error).message };
            throw e;
          }
        }
        for (const a of axisesToCapture) {
          capturedData[a] = captureOne(a, perMeeting);
        }
        // P3 snapshot v1：附 _meta 让 restore 路由识别格式 + 拿到原始 meeting list
        capturedData._meta = {
          snapshotVersion: 1,
          meetingIds,
          scopeKind,
          scopeId,
          axis,
          capturedAt: new Date().toISOString(),
        };
      } catch (e) {
        request.log.error({ scopeKind, scopeId, axis, captureFailed }, 'snapshot capture failed');
        reply.status(500);
        const failedDetail = captureFailed
          ? ` (meeting ${captureFailed.meetingId.slice(0, 8)}: ${(captureFailed as { message: string }).message})`
          : '';
        return {
          error: 'Internal Server Error',
          message: `snapshot capture failed${failedDetail}`,
        };
      }

      // 4. library × all 大尺寸警告
      let warning: string | undefined;
      const sizeBytes = Buffer.byteLength(JSON.stringify(capturedData), 'utf8');
      if (scopeKind === 'library' && axis === 'all' && sizeBytes > 5 * 1024 * 1024) {
        warning = `snapshot ~${(sizeBytes / 1024 / 1024).toFixed(1)} MB across ${meetingIds.length} meetings, consider narrowing scope`;
      } else if (sizeBytes > 5 * 1024 * 1024) {
        warning = `snapshot ~${(sizeBytes / 1024 / 1024).toFixed(1)} MB`;
      }

      // 5. 写占位 mn_runs（满足 mn_axis_versions.run_id NOT NULL FK）
      let runId: string;
      try {
        const r = await engine.deps.db.query(
          `INSERT INTO mn_runs (scope_kind, scope_id, axis, state, triggered_by, started_at, finished_at, metadata)
             VALUES ($1, $2, $3, 'succeeded', 'manual', NOW(), NOW(), $4::jsonb)
             RETURNING id`,
          [
            scopeKind,
            scopeKind === 'library' || scopeKind === 'meeting' ? null : scopeId, // mn_runs.scope_id 是 UUID，meeting 的 assets.id 不一定符合 → 保留在 metadata
            axis,
            JSON.stringify({
              kind: 'manual_snapshot',
              snapshotOnly: true,
              meetingCount: meetingIds.length,
              meetingScopeId: scopeKind === 'meeting' ? scopeId : null,
              labelHint: body.label ?? null,
            }),
          ],
        );
        runId = r.rows[0].id as string;
      } catch (e) {
        request.log.error({ err: e }, 'placeholder mn_runs insert failed');
        reply.status(500);
        return { error: 'Internal Server Error', message: 'snapshot run-anchor insert failed' };
      }

      // 6. 调 versionStore.snapshot 写入（已自动算 vN + diff_vs_prev）
      try {
        const result = await engine.versionStore.snapshot({
          runId,
          scopeKind,
          // mn_axis_versions.scope_id 是 UUID；对 scopeKind='meeting'（assets.id 可能不是 uuid）
          // 写 null，把真实 meetingId 留在 metadata（已存在 mn_runs.metadata.meetingScopeId）。
          // project/client/topic 的 scopeId 已是 UUID，直接传。
          scopeId: scopeKind === 'library' || scopeKind === 'meeting' ? null : (scopeId as string),
          axis,
          data: capturedData,
        });
        return {
          versionId: result.id,
          versionLabel: result.versionLabel,
          prevVersionId: result.prevVersionId,
          diff: result.diff,
          runId,
          sizeBytes,
          meetingCount: meetingIds.length,
          warning,
        };
      } catch (e) {
        request.log.error({ err: e, runId }, 'versionStore.snapshot failed');
        // 占位 run 已写但 version 未写入 → run 是孤儿，可接受（无 FK 反向影响）
        reply.status(500);
        return { error: 'Internal Server Error', message: `snapshot insert failed: ${(e as Error).message}` };
      }
    });

    /**
     * POST /versions/:id/restore —— 把 mn_axis_versions.snapshot 反向写回 mn_*
     *
     * 配套 P0 source 列：写回行 source='restored'，仅清掉
     * source IN ('llm_extracted','restored') 的旧行，manual_import / human_edit 保留。
     *
     * 仅处理 snapshotVersion=1 格式（数组项有 __meeting_id 标记 + _meta.meetingIds）。
     * 旧 snapshot（无 _meta.snapshotVersion）→ 422 LEGACY_SNAPSHOT，提示先 POST /versions 再试。
     */
    fastify.post('/versions/:id/restore', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as { dryRun?: boolean };
      const dryRun = body.dryRun === true;
      if (!UUID_RE.test(id)) {
        reply.status(404);
        return { error: 'Not Found' };
      }

      // 1. 读 snapshot
      const verR = await engine.deps.db.query(
        `SELECT id, scope_kind, scope_id::text AS scope_id, axis, version_label, snapshot
           FROM mn_axis_versions WHERE id = $1`,
        [id],
      );
      if (verR.rows.length === 0) {
        reply.status(404);
        return { error: 'Not Found', message: `version ${id.slice(0, 8)}… not found` };
      }
      const ver = verR.rows[0];
      const snapshot = ver.snapshot ?? {};
      if (snapshot._meta?.snapshotVersion !== 1) {
        reply.status(422);
        return {
          error: 'Unprocessable Entity',
          code: 'LEGACY_SNAPSHOT',
          message: `version ${ver.version_label} 是早期格式（缺 _meta.snapshotVersion），无法反向解构。请先 POST /versions 写一份新快照再试。`,
        };
      }

      const meetingIds: string[] = Array.isArray(snapshot._meta.meetingIds) ? snapshot._meta.meetingIds : [];
      const scopeKindFromSnap = snapshot._meta.scopeKind ?? ver.scope_kind;
      const scopeIdFromSnap = snapshot._meta.scopeId ?? ver.scope_id;

      // 2. 反写 schema 表 —— subDim → mn_* 列映射
      // 数组型: 用 __meeting_id 路由到原 meeting，DELETE source IN llm/restored 后逐行 INSERT
      // 单例型: 按 meeting_id 索引（也支持单 meeting 直接对象）
      type RestoreEntry = {
        table: string;
        kind: 'array_per_meeting' | 'singleton_per_meeting' | 'global_judgments';
        cols: string[];                  // 数组型 row 取的列
        scopeIdCol?: 'scope_id' | null;  // 写回是否填 scope_id（risks/decisions/assumptions/open_questions 是）
      };
      const SCHEMA: Record<string, RestoreEntry> = {
        'people.commitments':       { table: 'mn_commitments', kind: 'array_per_meeting',
          cols: ['id', 'person_id', 'text', 'due_at', 'state', 'progress'] },
        'people.role_trajectory':   { table: 'mn_role_trajectory_points', kind: 'array_per_meeting',
          cols: ['person_id', 'role_label', 'confidence'] },
        'people.speech_quality':    { table: 'mn_speech_quality', kind: 'array_per_meeting',
          cols: ['person_id', 'entropy_pct', 'followed_up_count', 'quality_score', 'sample_quotes'] },
        'people.silence_signals':   { table: 'mn_silence_signals', kind: 'array_per_meeting',
          cols: ['person_id', 'topic_id', 'state', 'anomaly_score'] },
        'projects.decisions':       { table: 'mn_decisions', kind: 'array_per_meeting',
          cols: ['id', 'title', 'proposer_person_id', 'confidence', 'is_current', 'rationale', 'based_on_ids', 'superseded_by_id'],
          scopeIdCol: 'scope_id' },
        'projects.assumptions':     { table: 'mn_assumptions', kind: 'array_per_meeting',
          cols: ['id', 'text', 'evidence_grade', 'verification_state', 'confidence', 'underpins_decision_ids'],
          scopeIdCol: 'scope_id' },
        'projects.open_questions':  { table: 'mn_open_questions', kind: 'array_per_meeting',
          cols: ['id', 'text', 'category', 'status', 'times_raised', 'owner_person_id'],
          scopeIdCol: 'scope_id' },
        'projects.risks':           { table: 'mn_risks', kind: 'array_per_meeting',
          cols: ['id', 'text', 'severity', 'mention_count', 'heat_score', 'trend', 'action_taken'],
          scopeIdCol: 'scope_id' },
        'knowledge.judgments':      { table: 'mn_judgments', kind: 'global_judgments',
          cols: ['id', 'text', 'domain', 'generality_score', 'reuse_count'] },
        'knowledge.mental_models':  { table: 'mn_mental_model_invocations', kind: 'array_per_meeting',
          cols: ['id', 'model_name', 'invoked_by_person_id', 'correctly_used', 'outcome', 'confidence'] },
        'knowledge.cognitive_biases': { table: 'mn_cognitive_biases', kind: 'array_per_meeting',
          cols: ['id', 'bias_type', 'where_excerpt', 'by_person_id', 'severity', 'mitigated'] },
        'knowledge.counterfactuals':{ table: 'mn_counterfactuals', kind: 'array_per_meeting',
          cols: ['id', 'rejected_path', 'rejected_by_person_id', 'tracking_note', 'next_validity_check_at', 'current_validity'] },
        'knowledge.evidence_grades': { table: 'mn_evidence_grades', kind: 'singleton_per_meeting',
          cols: ['dist_a', 'dist_b', 'dist_c', 'dist_d', 'weighted_score'] },
        'meta.decision_quality':    { table: 'mn_decision_quality', kind: 'singleton_per_meeting',
          cols: ['overall', 'clarity', 'actionable', 'traceable', 'falsifiable', 'aligned', 'notes'] },
        'meta.meeting_necessity':   { table: 'mn_meeting_necessity', kind: 'singleton_per_meeting',
          cols: ['verdict', 'suggested_duration_min', 'reasons'] },
        'meta.affect_curve':        { table: 'mn_affect_curve', kind: 'singleton_per_meeting',
          cols: ['samples', 'tension_peaks', 'insight_points'] },
      };

      const affected: Record<string, Record<string, { deleted: number; inserted: number; skipped: number }>> = {};

      // 3. 遍历 snapshot.{axis}.{subDim} 反写
      const axesInSnap = Object.keys(snapshot).filter((k) => k !== '_meta');
      const client = engine.deps.db; // 简化：复用 pool 上的 query；事务用一个连接更安全，但 dryRun 不改不需要

      const exec = async (sql: string, args: unknown[]) => {
        if (dryRun) return { rowCount: 0 };
        return client.query(sql, args);
      };

      for (const ax of axesInSnap) {
        const axisData = snapshot[ax];
        if (!axisData || typeof axisData !== 'object') continue;
        affected[ax] = {};
        for (const [sub, val] of Object.entries(axisData as Record<string, any>)) {
          const key = `${ax}.${sub}`;
          const def = SCHEMA[key];
          if (!def) {
            affected[ax][sub] = { deleted: 0, inserted: 0, skipped: 1 };
            continue;
          }
          const stat = { deleted: 0, inserted: 0, skipped: 0 };

          // ---- array_per_meeting / global_judgments：DELETE source IN(llm,restored) → INSERT each ----
          if (def.kind === 'array_per_meeting' || def.kind === 'global_judgments') {
            const items: any[] = Array.isArray(val) ? val : [];
            // delete preexisting LLM/restored rows for these meetings
            if (def.kind === 'array_per_meeting' && meetingIds.length > 0) {
              const delR = await exec(
                `DELETE FROM ${def.table} WHERE meeting_id = ANY($1::uuid[]) AND source IN ('llm_extracted', 'restored')`,
                [meetingIds],
              );
              stat.deleted = (delR as any).rowCount ?? 0;
            } else if (def.kind === 'global_judgments' && meetingIds.length > 0) {
              // mn_judgments 没有 meeting_id，按 abstracted_from_meeting_id / linked_meeting_ids 过滤
              const delR = await exec(
                `DELETE FROM ${def.table}
                  WHERE source IN ('llm_extracted','restored')
                    AND (abstracted_from_meeting_id = ANY($1::uuid[]) OR linked_meeting_ids && $1::uuid[])`,
                [meetingIds],
              );
              stat.deleted = (delR as any).rowCount ?? 0;
            }

            // INSERT each item
            for (const item of items) {
              try {
                const mid = item.__meeting_id ?? meetingIds[0]; // global_judgments fallback
                const cols = def.kind === 'array_per_meeting'
                  ? ['meeting_id', ...(def.scopeIdCol ? ['scope_id'] : []), ...def.cols, 'source']
                  : ['abstracted_from_meeting_id', ...def.cols, 'linked_meeting_ids', 'source'];
                const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
                const values: any[] = def.kind === 'array_per_meeting'
                  ? [mid, ...(def.scopeIdCol ? [scopeIdFromSnap] : []), ...def.cols.map((c) => item[c] ?? null), 'restored']
                  : [mid, ...def.cols.map((c) => item[c] ?? null), Array.isArray(item.linked_meeting_ids) ? item.linked_meeting_ids : meetingIds, 'restored'];
                // mn_judgments.linked_meeting_ids 是 uuid[] → 强制 cast 防止 pg 选错类型
                const sqlBody = def.kind === 'global_judgments'
                  ? `INSERT INTO ${def.table} (${cols.join(', ')}) VALUES (${placeholders.replace(/\$(\d+),\s*'restored'\)$/, "$$$1::uuid[], 'restored')")})`
                  : `INSERT INTO ${def.table} (${cols.join(', ')}) VALUES (${placeholders})`;
                await exec(sqlBody, values);
                stat.inserted += 1;
              } catch (e) {
                stat.skipped += 1;
                request.log.warn({ table: def.table, err: (e as Error).message }, 'restore item insert failed');
              }
            }
          }

          // ---- singleton_per_meeting：UPSERT per meeting ----
          if (def.kind === 'singleton_per_meeting') {
            // 形态可能是 { mid1: {...}, mid2: {...} } 或者 单 meeting 直接 {...}
            const perMeeting: Array<[string, any]> =
              meetingIds.length === 1 && typeof val === 'object' && val !== null && !Object.keys(val).some((k) => k.length > 30)
                ? [[meetingIds[0], val]]
                : Object.entries(val as Record<string, any>);
            for (const [mid, payload] of perMeeting) {
              if (!payload || typeof payload !== 'object') { stat.skipped += 1; continue; }
              const cols = ['meeting_id', ...def.cols, 'source'];
              const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
              const values = [mid, ...def.cols.map((c) => {
                const v = payload[c];
                if (v && typeof v === 'object') return JSON.stringify(v);
                return v ?? null;
              }), 'restored'];
              const updateSet = def.cols.map((c) => `${c} = EXCLUDED.${c}`).join(', ');
              const sqlBody = `INSERT INTO ${def.table} (${cols.join(', ')}) VALUES (${placeholders})
                  ON CONFLICT (meeting_id) DO UPDATE SET ${updateSet}, source = 'restored'
                  WHERE ${def.table}.source NOT IN ('manual_import','human_edit')`;
              try {
                await exec(sqlBody, values);
                stat.inserted += 1;
              } catch (e) {
                stat.skipped += 1;
                request.log.warn({ table: def.table, err: (e as Error).message }, 'restore singleton upsert failed');
              }
            }
          }

          affected[ax][sub] = stat;
        }
      }

      if (dryRun) {
        return {
          fromVersion: { id: ver.id, label: ver.version_label, axis: ver.axis, scopeKind: ver.scope_kind, scopeId: ver.scope_id },
          dryRun: true,
          affected,
        };
      }

      // 4. 写新 mn_runs 占位 + 新 mn_axis_versions（label='restored-from-vN'）
      const runIns = await engine.deps.db.query(
        `INSERT INTO mn_runs (scope_kind, scope_id, axis, state, triggered_by, started_at, finished_at, metadata)
           VALUES ($1, $2, $3, 'succeeded', 'manual', NOW(), NOW(), $4::jsonb)
           RETURNING id`,
        [
          ver.scope_kind,
          ver.scope_kind === 'library' || ver.scope_kind === 'meeting' ? null : ver.scope_id,
          ver.axis,
          JSON.stringify({ kind: 'restore', fromVersionId: ver.id, fromVersionLabel: ver.version_label }),
        ],
      );
      const newRunId = runIns.rows[0].id as string;

      const newVer = await engine.versionStore.snapshot({
        runId: newRunId,
        scopeKind: ver.scope_kind,
        scopeId: ver.scope_kind === 'library' || ver.scope_kind === 'meeting' ? null : ver.scope_id,
        axis: ver.axis,
        data: snapshot, // 同一份内容复用，确保 vN 时间轴线性
      });

      return {
        fromVersion: { id: ver.id, label: ver.version_label, axis: ver.axis, scopeKind: ver.scope_kind, scopeId: ver.scope_id },
        dryRun: false,
        affected,
        newRunId,
        newVersionId: newVer.id,
        newVersionLabel: `restored-from-${ver.version_label}`,
      };
    });

    fastify.get('/versions/:scopeKind/:axis', { preHandler: authenticate }, async (request) => {
      const { scopeKind, axis } = request.params as { scopeKind: string; axis: string };
      const q = request.query as { scopeId?: string; limit?: string };
      return {
        items: await engine.listAxisVersions(
          { kind: scopeKind as any, id: q.scopeId },
          axis as any,
        ),
      };
    });

    fastify.get('/versions/:id/diff', { preHandler: authenticate }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const q = request.query as { vs?: string };
      if (!q.vs) { reply.status(400); return { error: 'Bad Request', message: 'vs query param required' }; }
      try {
        const d = await engine.diffVersions(id, q.vs);
        if (!d) { reply.status(404); return { error: 'Not Found' }; }
        return d;
      } catch (e) {
        // 引擎抛错（版本不存在/解析失败）通常意味着请求的版本 id 不在库 ·
        // 转 404 让前端走 fallback，避免 500 满屏
        request.log.warn({ id, vs: q.vs, err: e }, 'diffVersions failed → 404');
        reply.status(404);
        return { error: 'Not Found', message: e instanceof Error ? e.message : 'diff failed' };
      }
    });

    // --------------------------------------------------------
    // Cross-axis links (PR4)
    // --------------------------------------------------------
    fastify.get('/crosslinks', { preHandler: authenticate }, async (request, reply) => {
      const q = request.query as { axis?: string; itemId?: string; scopeId?: string };
      if (!q.axis || !q.itemId) {
        reply.status(400);
        return { error: 'Bad Request', message: 'axis and itemId required' };
      }
      return {
        items: await engine.getCrossAxisLinks({
          scope: { kind: 'meeting', id: q.scopeId ?? undefined } as any,
          axis: q.axis as any,
          itemId: q.itemId,
        }),
      };
    });

    /**
     * GET /meetings/:id/cross-axis-clues?axis=people|projects|knowledge|meta
     *
     * 计算"此轴上的问题在其他轴的映射"的真实线索（替换 _axisShared.tsx 的 mock）。
     * 三条最高 leverage 关联（方案 2）：
     *   C1 人物→项目: 决策密度 × 高 heat 风险密度（"提议人 N 个决策对应 M 条高风险"）
     *   C2 项目→人物: 决策 owner 的承诺兑现率（"决策 owner 历史 commitment 兑现 X/Y"）
     *   C3 知识→项目: judgment 关联的未验证假设数（"判断 J 关联 N 条 untested assumption"）
     *
     * 纯 SQL，零 LLM。表都不存在 / count 为 0 时返空数组。
     */
    fastify.get('/meetings/:id/cross-axis-clues', { preHandler: authenticate }, async (request, reply) => {
      const { id: meetingId } = request.params as { id: string };
      const q = request.query as { axis?: string };
      if (!UUID_RE.test(meetingId)) {
        return { items: [] };
      }
      const axis = (q.axis ?? 'people') as 'people' | 'projects' | 'knowledge' | 'meta';
      const db = engine.deps.db;
      const items: Array<{
        targetAxis: string;
        label: string;
        detail: string;
        count: number;
        to: string;
        anchor?: { kind: string; ids: string[] };
      }> = [];

      try {
        if (axis === 'people') {
          // C1 人物→项目: 该会上提议人 × 关联风险数。heat 阈值放宽到 ≥1（含所有 mention）
          // 提议人门槛降到 ≥1（小会议只有几条决策也能命中）
          const r = await db.query(
            `WITH proposers AS (
               SELECT proposer_person_id AS pid, COUNT(*)::int AS dcount,
                      array_agg(id) AS decision_ids
                 FROM mn_decisions
                WHERE node_status = 'active' AND meeting_id = $1::uuid AND proposer_person_id IS NOT NULL
                GROUP BY proposer_person_id
             ),
             scope_risks AS (
               SELECT COUNT(*)::int AS rcount FROM mn_risks
                WHERE node_status = 'active' AND COALESCE(heat_score, 0) >= 1
                  AND (scope_id IN (SELECT scope_id FROM mn_scope_members WHERE meeting_id = $1::uuid)
                       OR scope_id IS NULL)
             )
             SELECT p.pid, p.dcount, sr.rcount, mp.canonical_name AS pname,
                    p.decision_ids
               FROM proposers p
               CROSS JOIN scope_risks sr
               LEFT JOIN mn_people mp ON mp.id = p.pid
              WHERE sr.rcount > 0
              ORDER BY p.dcount DESC LIMIT 5`,
            [meetingId],
          ).catch(() => ({ rows: [] as any[] }));
          for (const row of r.rows) {
            items.push({
              targetAxis: '项目',
              label: '项目轴 · 风险热度',
              detail: `${row.pname ?? row.pid?.slice(0, 6)} 提的 ${row.dcount} 项决策，本会议（含 scope）共 ${row.rcount} 条风险`,
              count: row.rcount,
              to: `/meeting/${meetingId}/a`,
              anchor: { kind: 'risk-by-proposer', ids: [String(row.pid)] },
            });
          }
        }

        if (axis === 'projects') {
          // C2 项目→人物: 决策 owner 的承诺兑现统计
          // 区分有意义的 state：'done' 真完成；'at_risk'/'slipped' 真脱轨；'on_track' 默认状态视作未明
          // 用"明确兑现率 = done / (done + slipped)"避免被默认 on_track 噪音拉到 100%
          const r = await db.query(
            `WITH proposers AS (
               SELECT DISTINCT proposer_person_id AS pid FROM mn_decisions
                WHERE node_status = 'active' AND meeting_id = $1::uuid AND proposer_person_id IS NOT NULL
             ),
             stats AS (
               SELECT c.person_id AS pid,
                      COUNT(*) FILTER (WHERE c.state = 'done')::int AS done_count,
                      COUNT(*) FILTER (WHERE c.state = 'slipped')::int AS slipped_count,
                      COUNT(*) FILTER (WHERE c.state = 'at_risk')::int AS at_risk_count,
                      COUNT(*)::int AS total_count
                 FROM mn_commitments c
                 JOIN proposers p ON p.pid = c.person_id AND c.node_status = 'active'
                GROUP BY c.person_id
             )
             SELECT s.pid, s.done_count, s.slipped_count, s.at_risk_count, s.total_count,
                    mp.canonical_name AS pname
               FROM stats s
               LEFT JOIN mn_people mp ON mp.id = s.pid
              WHERE s.total_count >= 1
              ORDER BY (s.slipped_count + s.at_risk_count) DESC, s.total_count DESC LIMIT 5`,
            [meetingId],
          ).catch(() => ({ rows: [] as any[] }));
          for (const row of r.rows) {
            const issues = row.slipped_count + row.at_risk_count;
            const detail = issues > 0
              ? `${row.pname ?? row.pid?.slice(0, 6)} 的 ${row.total_count} 条 commitment 中 ${row.slipped_count} 条已脱轨、${row.at_risk_count} 条 at_risk`
              : `${row.pname ?? row.pid?.slice(0, 6)} 共 ${row.total_count} 条 commitment（${row.done_count} 已完成，其余 on_track 待跟进）`;
            items.push({
              targetAxis: '人物',
              label: '人物轴 · 承诺兑现',
              detail,
              count: issues > 0 ? issues : row.total_count,
              to: `/meeting/${meetingId}/c`,
              anchor: { kind: 'commitments-by-person', ids: [String(row.pid)] },
            });
          }
        }

        if (axis === 'knowledge') {
          // C3 知识→项目: high-generality judgment 关联的 untested assumption 数
          // mn_assumptions.underpins_decision_ids 与 mn_decisions.based_on_ids 没直接 join，
          // 改用同 meeting 的所有未 verified assumption 作粗略代理
          const r = await db.query(
            `WITH top_judgments AS (
               SELECT id, text, generality_score FROM mn_judgments
                WHERE node_status = 'active' AND $1::uuid = ANY(linked_meeting_ids)
                  AND COALESCE(generality_score, 0) >= 0.7
                ORDER BY generality_score DESC LIMIT 3
             ),
             untested AS (
               SELECT COUNT(*)::int AS acount FROM mn_assumptions
                WHERE node_status = 'active' AND meeting_id = $1::uuid
                  AND COALESCE(verification_state, 'untested') NOT IN ('verified','falsified')
             )
             SELECT j.id, j.text, j.generality_score, u.acount
               FROM top_judgments j CROSS JOIN untested u
              WHERE u.acount > 0`,
            [meetingId],
          ).catch(() => ({ rows: [] as any[] }));
          for (const row of r.rows) {
            const snippet = String(row.text ?? '').slice(0, 30);
            items.push({
              targetAxis: '项目',
              label: '项目轴 · 假设清单',
              detail: `判断「${snippet}…」关联 ${row.acount} 条未验证假设`,
              count: row.acount,
              to: `/meeting/${meetingId}/a`,
              anchor: { kind: 'assumptions', ids: [String(row.id)] },
            });
          }
        }
      } catch (e) {
        request.log.warn({ meetingId, axis, err: e }, 'cross-axis-clues compute failed');
      }

      return { items };
    });

    /**
     * GET /cross-axis-clues?axis=&scopeKind=&scopeId=
     *
     * scope 级聚合 — 给 /meeting/axes/* axis 聚合页用。同 schema、跨该 scope 下所有 meeting。
     * scopeId 为空时跨全库。
     */
    fastify.get('/cross-axis-clues', { preHandler: authenticate }, async (request, reply) => {
      const q = request.query as { axis?: string; scopeKind?: string; scopeId?: string };
      const axis = (q.axis ?? 'people') as 'people' | 'projects' | 'knowledge' | 'meta';
      const db = engine.deps.db;
      const items: Array<{
        targetAxis: string; label: string; detail: string; count: number;
        to: string; anchor?: { kind: string; ids: string[] };
      }> = [];

      const scopeId = q.scopeId && UUID_RE.test(q.scopeId) ? q.scopeId : null;
      const meetingFilter = scopeId
        ? `meeting_id IN (SELECT meeting_id FROM mn_scope_members WHERE scope_id = $1::uuid)`
        : `TRUE`;
      const params: any[] = scopeId ? [scopeId] : [];

      try {
        if (axis === 'people') {
          const r = await db.query(
            `WITH proposers AS (
               SELECT proposer_person_id AS pid, COUNT(*)::int AS dcount
                 FROM mn_decisions
                WHERE node_status = 'active' AND proposer_person_id IS NOT NULL AND ${meetingFilter}
                GROUP BY proposer_person_id
                HAVING COUNT(*) >= 2
             ),
             scope_risks AS (
               SELECT COUNT(*)::int AS rcount FROM mn_risks
                WHERE node_status = 'active' AND COALESCE(heat_score, 0) >= 1
                  ${scopeId ? `AND scope_id = $1::uuid` : ``}
             )
             SELECT p.pid, p.dcount, sr.rcount, mp.canonical_name AS pname
               FROM proposers p CROSS JOIN scope_risks sr
               LEFT JOIN mn_people mp ON mp.id = p.pid
              WHERE sr.rcount > 0
              ORDER BY p.dcount DESC LIMIT 5`,
            params,
          ).catch(() => ({ rows: [] as any[] }));
          for (const row of r.rows) {
            items.push({
              targetAxis: '项目',
              label: '项目轴 · 风险热度',
              detail: `${row.pname ?? row.pid?.slice(0,6)} 在该 scope 下提了 ${row.dcount} 项决策；scope 累积 ${row.rcount} 条风险`,
              count: row.dcount,
              to: '/meeting/axes/projects',
              anchor: { kind: 'risk-by-proposer', ids: [String(row.pid)] },
            });
          }
        }

        if (axis === 'projects') {
          const r = await db.query(
            `WITH proposers AS (
               SELECT DISTINCT proposer_person_id AS pid FROM mn_decisions
                WHERE node_status = 'active' AND proposer_person_id IS NOT NULL AND ${meetingFilter}
             ),
             stats AS (
               SELECT c.person_id AS pid,
                      COUNT(*) FILTER (WHERE c.state = 'done')::int AS done_count,
                      COUNT(*) FILTER (WHERE c.state = 'slipped')::int AS slipped_count,
                      COUNT(*) FILTER (WHERE c.state = 'at_risk')::int AS at_risk_count,
                      COUNT(*)::int AS total_count
                 FROM mn_commitments c
                 JOIN proposers p ON p.pid = c.person_id AND c.node_status = 'active'
                GROUP BY c.person_id
             )
             SELECT s.pid, s.done_count, s.slipped_count, s.at_risk_count, s.total_count,
                    mp.canonical_name AS pname
               FROM stats s
               LEFT JOIN mn_people mp ON mp.id = s.pid
              WHERE s.total_count >= 1
              ORDER BY (s.slipped_count + s.at_risk_count) DESC, s.total_count DESC LIMIT 5`,
            params,
          ).catch(() => ({ rows: [] as any[] }));
          for (const row of r.rows) {
            const issues = row.slipped_count + row.at_risk_count;
            const detail = issues > 0
              ? `${row.pname ?? row.pid?.slice(0,6)} 跨 scope 共 ${row.total_count} 条 commitment：${row.slipped_count} 已脱轨 / ${row.at_risk_count} at_risk`
              : `${row.pname ?? row.pid?.slice(0,6)} 跨 scope 共 ${row.total_count} 条 commitment（${row.done_count} 完成，其余 on_track）`;
            items.push({
              targetAxis: '人物', label: '人物轴 · 承诺兑现',
              detail, count: issues > 0 ? issues : row.total_count,
              to: '/meeting/axes/people',
              anchor: { kind: 'commitments-by-person', ids: [String(row.pid)] },
            });
          }
        }

        if (axis === 'knowledge') {
          const r = await db.query(
            `WITH top_judgments AS (
               SELECT id, text, generality_score FROM mn_judgments
                WHERE node_status = 'active' AND COALESCE(generality_score, 0) >= 0.7
                  ${scopeId ? `AND linked_meeting_ids && (SELECT array_agg(meeting_id::uuid) FROM mn_scope_members WHERE scope_id = $1::uuid)` : ``}
                ORDER BY generality_score DESC LIMIT 3
             ),
             untested AS (
               SELECT COUNT(*)::int AS acount FROM mn_assumptions
                WHERE node_status = 'active' AND COALESCE(verification_state,'untested') NOT IN ('verified','falsified')
                  AND ${meetingFilter}
             )
             SELECT j.id, j.text, j.generality_score, u.acount
               FROM top_judgments j CROSS JOIN untested u
              WHERE u.acount > 0`,
            params,
          ).catch(() => ({ rows: [] as any[] }));
          for (const row of r.rows) {
            const snippet = String(row.text ?? '').slice(0, 30);
            items.push({
              targetAxis: '项目', label: '项目轴 · 假设清单',
              detail: `判断「${snippet}…」该 scope 下关联 ${row.acount} 条未验证假设`,
              count: row.acount,
              to: '/meeting/axes/projects',
              anchor: { kind: 'assumptions', ids: [String(row.id)] },
            });
          }
        }
      } catch (e) {
        request.log.warn({ axis, scopeId, err: e }, 'scope cross-axis-clues failed');
      }

      return { items };
    });

    fastify.post('/crosslinks/recompute', { preHandler: authenticate }, async (request) => {
      const body = request.body as { scopeKind?: string; scopeId?: string };
      const result = await engine.crossLinks.recomputeForScope(
        (body?.scopeKind as any) ?? 'library',
        body?.scopeId ?? null,
        null,
      );
      return result;
    });

    // --------------------------------------------------------
    // Longitudinal (PR5)
    // --------------------------------------------------------
    fastify.get('/scopes/:id/longitudinal/:kind', { preHandler: authenticate }, async (request, reply) => {
      const { id, kind } = request.params as { id: string; kind: string };
      if (!['belief_drift', 'decision_tree', 'model_hit_rate'].includes(kind)) {
        reply.status(400);
        return { error: 'Bad Request', message: 'kind must be belief_drift|decision_tree|model_hit_rate' };
      }
      return engine.getLongitudinal(id, kind as any);
    });

    fastify.post('/longitudinal/recompute', { preHandler: authenticate }, async (request) => {
      const body = request.body as { scopeId?: string; kind?: string };
      return engine.computeLongitudinal({
        scopeId: body?.scopeId ?? null,
        kind: body?.kind as any,
      });
    });
  };
}
