// api/src/routes/v1/index.ts
// /api/v1 稳定契约路由（ADR-006 P1.7）
// 独立存放，严格遵循规则 9：从认证上下文取 workspaceId 并显式传给查询层，所有列表/详情附带 ViewMeta。

import type { FastifyInstance } from 'fastify';
import { query as defaultQuery } from '../../db/connection.js';
import { authenticate } from '../../middleware/auth.js';
import { currentWorkspaceId, NO_WORKSPACE_SENTINEL, withWorkspaceTx } from '../../kernel/workspace/index.js';
import { buildViewMeta } from '../../kernel/contracts/index.js';
import { EgressBlockedError, listEgressAudit } from '../../kernel/egress/index.js';
import {
  getPlanningBundle, getCeoPlanningGoalBoard, agendaCommand, AgendaError, saveAgendaItem, type GetPlanningOptions,
  getCeoOkrCoverage,
  saveCeoOkrConfig,
  setCeoOkrPreferredLine,
  type OkrKrConfig,
  pushDailyFocusToFeishu,
  exportPlanningMarkdown,
  synthesizeDailyFocusReport,
  maskWebhookUrl,
  resolvePushDestination,
  readWorkspacePushSettings,
  saveWorkspacePushSettings,
} from '../../modules/ceo/index.js';
import {
  readL3View,
  getMeetingTopicBriefs,
  getScopeTopicBriefs,
  getPersonDossier,
  listPeopleV1,
  listRelationsForReview,
  confirmRelation,
  rejectRelation,
  listUnresolvedMentions,
  bindUnresolvedMention,
  bindUnownedCommitment,
  setCommitmentStatus,
  readCommitmentTriage,
  type L3ViewName,
} from '../../modules/meeting-notes/index.js';
import { V1_CEO_ROOMS, V1_LEDGER_KINDS } from './schema.js';

export interface V1RoutesDeps {
  dbQuery?: (sql: string, params?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
}

const LEDGER_VIEW_MAP: Record<(typeof V1_LEDGER_KINDS)[number], L3ViewName> = {
  commitments: 'v_commitment_ledger',
  decisions: 'v_decision_lineage',
  assumptions: 'v_assumption_status',
  questions: 'v_question_ledger',
  risks: 'v_risk_heat',
  judgments: 'v_judgment_reuse',
};

const ROOM_PRIMARY_VIEW: Record<(typeof V1_CEO_ROOMS)[number], L3ViewName> = {
  compass: 'v_decision_lineage',
  boardroom: 'v_commitment_ledger',
  tower: 'v_commitment_ledger',
  'war-room': 'v_judgment_reuse',
  situation: 'v_risk_heat',
  balcony: 'v_person_reliability',
  panorama: 'v_decision_lineage',
};

export function createV1Routes(deps: V1RoutesDeps = {}) {
  const dbQuery = deps.dbQuery ?? defaultQuery;
  const db = { query: dbQuery };

  function inPlanningWorkspace<T>(id: string | null, task: (connection: typeof db) => Promise<T>) {
    return id && !deps.dbQuery ? withWorkspaceTx(id, task) : task(db);
  }
  function readPlan(id: string | null, opts: GetPlanningOptions) {
    return inPlanningWorkspace(id, connection => getPlanningBundle(connection, id, opts));
  }

  return async function v1Routes(fastify: FastifyInstance): Promise<void> {
    fastify.addHook('preHandler', authenticate);

    // 1. 会议列表
    fastify.get('/meetings', async (request) => {
      const wsId = currentWorkspaceId(request);
      const q = (request.query as Record<string, string | undefined>) ?? {};
      const limit = Math.min(Math.max(1, Number(q.limit) || 20), 100);
      const offset = Math.max(0, Number(q.offset) || 0);

      const where = wsId
        ? `WHERE (m.workspace_id = $1::uuid OR m.workspace_id IN (SELECT id FROM workspaces WHERE is_shared))`
        : ``;
      const listParams = wsId ? [wsId, limit, offset] : [limit, offset];
      const countParams = wsId ? [wsId] : [];
      const limitIdx = wsId ? 2 : 1;
      const offsetIdx = wsId ? 3 : 2;

      const [rowsRes, countRes] = await Promise.all([
        dbQuery(
          `SELECT m.id::text AS id, m.title, m.meeting_date,
                  a.metadata->'analysis'->'_generated'->>'by' AS source,
                  m.created_at, a.updated_at
             FROM v_mn_meeting m
             LEFT JOIN assets a ON a.id::text = m.id::text
             ${where}
            ORDER BY m.created_at DESC
            LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
          listParams,
        ),
        dbQuery(`SELECT COUNT(*)::int AS total FROM v_mn_meeting m ${where}`, countParams),
      ]);

      const items = rowsRes.rows ?? [];
      const total = Number(countRes.rows?.[0]?.total ?? items.length);
      return {
        items,
        total,
        meta: buildViewMeta(items),
      };
    });

    // 2. 会议详情
    fastify.get<{ Params: { id: string } }>('/meetings/:id', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const { id } = request.params;
      const sql = wsId
        ? `SELECT m.id::text AS id, m.title, a.content, a.metadata,
                  m.meeting_date,
                  a.metadata->'analysis'->'_generated'->>'by' AS source,
                  m.created_at, a.updated_at
             FROM v_mn_meeting m
             LEFT JOIN assets a ON a.id::text = m.id::text
            WHERE m.id::text = $1
              AND (m.workspace_id = $2::uuid OR m.workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
            LIMIT 1`
        : `SELECT m.id::text AS id, m.title, a.content, a.metadata,
                  m.meeting_date,
                  a.metadata->'analysis'->'_generated'->>'by' AS source,
                  m.created_at, a.updated_at
             FROM v_mn_meeting m
             LEFT JOIN assets a ON a.id::text = m.id::text
            WHERE m.id::text = $1
            LIMIT 1`;

      const res = await dbQuery(sql, wsId ? [id, wsId] : [id]);
      const meeting = res.rows?.[0];
      if (!meeting) {
        return reply.code(404).send({ error: 'Not Found', code: 'MEETING_NOT_FOUND' });
      }
      return {
        meeting,
        meta: buildViewMeta([meeting]),
      };
    });

    // 2b. 会议议题优先视图（ADR-006 P2.2，零 LLM）
    fastify.get<{ Params: { id: string } }>('/meetings/:id/topics', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const res = await getMeetingTopicBriefs(db, wsId, request.params.id, request.auth?.via === 'api-key' ? 'admin' : 'workspace');
      if (!res) {
        return reply.code(404).send({ error: 'Not Found', code: 'MEETING_NOT_FOUND' });
      }
      return res;
    });

    // 2c. Scope 议题优先视图（ADR-006 P2.2，零 LLM）
    fastify.get<{ Params: { id: string } }>('/scopes/:id/topics', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const res = await getScopeTopicBriefs(db, wsId, request.params.id);
      if (!res) {
        return reply.code(404).send({ error: 'Not Found', code: 'SCOPE_NOT_FOUND' });
      }
      return res;
    });

    // 2d. 人物列表与人物单页（ADR-006 P2.4，零 LLM）
    fastify.get('/people', async (request) => {
      const wsId = currentWorkspaceId(request);
      const q = (request.query as Record<string, string | undefined>) ?? {};
      return listPeopleV1(db, wsId, { q: q.q, limit: q.limit ? Number(q.limit) : undefined });
    });

    fastify.get<{ Params: { id: string } }>('/people/:id/dossier', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const q = (request.query as Record<string, string | undefined>) ?? {};
      const dossier = await getPersonDossier(db, wsId, request.params.id, {
        scopeId: q.scopeId ?? null,
        meetingId: q.meetingId ?? null,
        days: q.days ? Number(q.days) : null,
      });
      if (!dossier) {
        return reply.code(404).send({ error: 'Not Found', code: 'PERSON_NOT_FOUND' });
      }
      return dossier;
    });

    // 2e. 内联复核通道（ADR-006 P2.5：复用 G2.4 关系确认/驳回 + 未解析人名绑定，全走 /api/v1）
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    fastify.get('/relations/review', async (request) => {
      const wsId = currentWorkspaceId(request);
      const q = (request.query as Record<string, string | undefined>) ?? {};
      const items = await listRelationsForReview(db, {
        workspaceId: wsId,
        status: q.status,
        rel: q.rel || undefined,
        meetingId: q.meetingId && UUID_RE.test(q.meetingId) ? q.meetingId : undefined,
        limit: q.limit ? Number(q.limit) : undefined,
      });
      const nodeId = q.nodeId && UUID_RE.test(q.nodeId) ? q.nodeId : null;
      const filtered = nodeId ? items.filter((r) => r.src.id === nodeId || r.dst.id === nodeId) : items;
      return { items: filtered };
    });

    fastify.post<{ Params: { id: string } }>('/relations/:id/confirm', async (request, reply) => {
      const { id } = request.params;
      if (!UUID_RE.test(id)) return reply.code(400).send({ error: 'Bad Request', code: 'INVALID_ID' });
      try {
        const relation = await confirmRelation(db, id, {
          workspaceId: currentWorkspaceId(request),
          userId: request.auth?.user?.id ?? null,
        });
        return { ok: true, relation };
      } catch (e: any) {
        const status = e?.code === 'NOT_FOUND' ? 404 : e?.code === 'NOT_PENDING' ? 409 : e?.code === 'WS_MISMATCH' ? 422 : 500;
        return reply.code(status).send({ error: 'Review Failed', code: e?.code, message: e?.message ?? String(e) });
      }
    });

    fastify.post<{ Params: { id: string } }>('/relations/:id/reject', async (request, reply) => {
      const { id } = request.params;
      const { reason } = (request.body ?? {}) as { reason?: string };
      if (!UUID_RE.test(id)) return reply.code(400).send({ error: 'Bad Request', code: 'INVALID_ID' });
      try {
        const relation = await rejectRelation(db, id, {
          workspaceId: currentWorkspaceId(request),
          userId: request.auth?.user?.id ?? null,
          reason: reason ?? null,
        });
        return { ok: true, relation };
      } catch (e: any) {
        const status = e?.code === 'NOT_FOUND' ? 404 : e?.code === 'NOT_PENDING' ? 409 : e?.code === 'WS_MISMATCH' ? 422 : 500;
        return reply.code(status).send({ error: 'Review Failed', code: e?.code, message: e?.message ?? String(e) });
      }
    });

    fastify.get('/unresolved-mentions', async (request) => {
      const q = (request.query as Record<string, string | undefined>) ?? {};
      const items = await listUnresolvedMentions(db, {
        status: q.status,
        limit: q.limit ? Number(q.limit) : undefined,
      });
      const meetingId = q.meetingId && UUID_RE.test(q.meetingId) ? q.meetingId : null;
      return { items: meetingId ? items.filter((m: any) => String(m.meetingId ?? m.meeting_id) === meetingId) : items };
    });

    fastify.post<{ Params: { id: string } }>('/unresolved-mentions/:id/bind', async (request, reply) => {
      const { id } = request.params;
      const { personId } = (request.body ?? {}) as { personId?: string };
      if (!UUID_RE.test(id) || !personId || !UUID_RE.test(personId)) {
        return reply.code(400).send({ error: 'Bad Request', code: 'INVALID_ID' });
      }
      try {
        return await bindUnresolvedMention(db, id, personId);
      } catch (e: any) {
        const status = e?.code === 'NOT_FOUND' || e?.code === 'PERSON_NOT_FOUND' ? 404 : 422;
        return reply.code(status).send({ error: 'Bind Failed', code: e?.code, message: e?.message ?? String(e) });
      }
    });

    fastify.post<{ Params: { id: string } }>('/commitments/:id/bind-person', async (request, reply) => {
      const { id } = request.params;
      const { personId } = (request.body ?? {}) as { personId?: string };
      if (!UUID_RE.test(id) || !personId || !UUID_RE.test(personId)) {
        return reply.code(400).send({ error: 'Bad Request', code: 'INVALID_ID' });
      }
      try {
        return await bindUnownedCommitment(db, id, personId, {
          workspaceId: currentWorkspaceId(request),
        });
      } catch (e: any) {
        const status = e?.code === 'NOT_FOUND' || e?.code === 'PERSON_NOT_FOUND' ? 404 : e?.code === 'WS_MISMATCH' ? 422 : 500;
        return reply.code(status).send({ error: 'Bind Failed', code: e?.code, message: e?.message ?? String(e) });
      }
    });

    // 承诺状态人工更新（规划台"承诺清理"）：写 human 关系边后刷新派生 state
    fastify.patch<{ Params: { id: string } }>('/commitments/:id/status', async (request, reply) => {
      const { id } = request.params;
      const body = (request.body ?? {}) as { status?: string; newDue?: string | null; note?: string | null };
      if (!UUID_RE.test(id)) return reply.code(400).send({ error: 'Bad Request', code: 'INVALID_ID' });
      const workspaceId = currentWorkspaceId(request);
      if (!workspaceId) return reply.code(403).send({ error: 'Forbidden', code: 'WORKSPACE_REQUIRED' });
      try {
        return await setCommitmentStatus(db, id, { status: body.status as any, newDue: body.newDue ?? null, note: body.note ?? null }, {
          workspaceId,
          actor: (request as any).auth?.user?.id ?? null,
        });
      } catch (e: any) {
        const code = e?.code;
        const status = code === 'NOT_FOUND' ? 404 : code === 'INVALID_STATUS' || code === 'INVALID_DUE' ? 400 : code === 'WS_MISMATCH' ? 422 : 500;
        return reply.code(status).send({ error: 'Update Failed', code, message: e?.message ?? String(e) });
      }
    });

    // 3. L3 账本读取
    fastify.get<{ Params: { kind: string } }>('/ledger/:kind', async (request, reply) => {
      const kind = request.params.kind as (typeof V1_LEDGER_KINDS)[number];
      const view = LEDGER_VIEW_MAP[kind];
      if (!view) {
        return reply.code(400).send({
          error: 'Bad Request',
          code: 'INVALID_LEDGER_KIND',
          message: `Unsupported ledger kind: ${request.params.kind}`,
        });
      }
      const wsId = currentWorkspaceId(request);
      const q = (request.query as Record<string, string | undefined>) ?? {};
      let quoteHitRate: number | null | undefined;
      try {
        const qr = await dbQuery(
          `SELECT (metadata->'qualityReport'->>'quoteMatchRate')::numeric AS rate
             FROM mn_runs
            WHERE ($1::uuid IS NULL OR workspace_id = $1::uuid)
              AND metadata ? 'qualityReport'
            ORDER BY created_at DESC
            LIMIT 1`,
          [wsId],
        );
        const val = qr.rows?.[0]?.rate;
        if (val != null && Number.isFinite(Number(val))) quoteHitRate = Number(val);
      } catch { /* optional */ }
      const res = await readL3View(db, view, {
        workspaceId: wsId,
        scopeId: q.scopeId ?? null,
        limit: Number(q.limit) || 50,
        quoteHitRate,
      });
      return {
        kind,
        items: res.items,
        meta: res.meta,
      };
    });

    // 4. CEO 房间摘要读取
    fastify.get<{ Params: { room: string } }>('/ceo/rooms/:room/summary', async (request, reply) => {
      const room = request.params.room as (typeof V1_CEO_ROOMS)[number];
      if (!V1_CEO_ROOMS.includes(room)) {
        return reply.code(400).send({
          error: 'Bad Request',
          code: 'INVALID_CEO_ROOM',
          message: `Unsupported CEO room: ${request.params.room}`,
        });
      }
      const wsId = currentWorkspaceId(request);
      const q = (request.query as Record<string, string | undefined>) ?? {};
      const scopeId = q.scopeId ?? null;

      const [viewRes, dirtyRes] = await Promise.all([
        readL3View(db, ROOM_PRIMARY_VIEW[room], {
          workspaceId: wsId,
          scopeId,
          limit: 50,
        }),
        dbQuery(
          `SELECT scope_id::text AS scope_id, axis, room, dirty_at, reason, mark_count,
                  COALESCE(basis_changed, FALSE) AS basis_changed
             FROM ceo_l4_dirty
            WHERE room = $1
              AND (cleared_at IS NULL OR dirty_at > cleared_at)
              AND ($2::uuid IS NULL OR workspace_id = $2::uuid)
              AND ($3::uuid IS NULL OR scope_id IS NULL OR scope_id = $3::uuid)
            ORDER BY dirty_at DESC`,
          [room, wsId, scopeId],
        ).catch(() => ({ rows: [] })),
      ]);

      return {
        room,
        dirty: dirtyRes.rows ?? [],
        items: viewRes.items,
        meta: viewRes.meta,
      };
    });

    // 5. CEO 规划台（每日焦点 + 每周复盘 + 保密外发门禁，ADR-006 P3.1–P3.3）
    // 承诺清理队列：逾期未结 + 久无截止日（规划台一键 完成/延期/取消）
    fastify.get('/ceo/planning/commitments/triage', async (request, reply) => {
      const workspaceId = currentWorkspaceId(request);
      if (!workspaceId) return reply.code(403).send({ error: 'Forbidden', code: 'WORKSPACE_REQUIRED' });
      const q = (request.query ?? {}) as { scopeId?: string; limit?: string };
      return readCommitmentTriage(db, { workspaceId, scopeId: q.scopeId ?? null, limit: q.limit ? Number(q.limit) : undefined });
    });

    fastify.get('/ceo/planning', async (request) => {
      const wsId = currentWorkspaceId(request);
      const q = (request.query as Record<string, string | undefined>) ?? {};
      return readPlan(wsId, {
        scopeId: q.scopeId ?? null,
        forceRefresh: q.refresh === '1' || q.refresh === 'true',
      });
    });

    fastify.get('/ceo/planning/goal-board', async (request) => {
      const wsId = currentWorkspaceId(request);
      const q = (request.query as Record<string, string | undefined>) ?? {};
      if (!wsId) return getCeoPlanningGoalBoard(db, null, { scopeId: q.scopeId ?? null });
      return inPlanningWorkspace(wsId, (conn) => getCeoPlanningGoalBoard(conn, wsId, { scopeId: q.scopeId ?? null }));
    });

    // A5.1 OKR 覆盖度、概念锚定配置导入（幂等）与首选故事线覆盖
    fastify.get('/ceo/okr/coverage', async (request) => {
      const wsId = currentWorkspaceId(request);
      const q = (request.query as Record<string, string | undefined>) ?? {};
      if (!wsId || wsId === NO_WORKSPACE_SENTINEL) return getCeoOkrCoverage(db, null, { scopeId: q.scopeId ?? null });
      return inPlanningWorkspace(wsId, (conn) => getCeoOkrCoverage(conn, wsId, { scopeId: q.scopeId ?? null }));
    });

    fastify.post('/ceo/okr/config', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId || wsId === NO_WORKSPACE_SENTINEL) {
        return reply.code(422).send({ error: 'Workspace Required', code: 'NO_WORKSPACE' });
      }
      const body = (request.body ?? {}) as { krs?: OkrKrConfig[] };
      if (!Array.isArray(body.krs)) {
        return reply.code(400).send({ error: 'Bad Request', code: 'INVALID_OKR_CONFIG', message: 'krs array is required' });
      }
      for (const item of body.krs) {
        if (!item?.id || !item?.objectiveId || !item?.objectiveTitle || !item?.title) {
          return reply.code(400).send({
            error: 'Bad Request',
            code: 'INVALID_OKR_ITEM',
            message: 'Each KR requires id, objectiveId, objectiveTitle, and title',
          });
        }
      }
      return inPlanningWorkspace(wsId, (conn) => saveCeoOkrConfig(conn, wsId, body.krs!));
    });

    fastify.patch<{ Params: { id: string } }>('/ceo/okr/krs/:id/preferred-line', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId || wsId === NO_WORKSPACE_SENTINEL) {
        return reply.code(422).send({ error: 'Workspace Required', code: 'NO_WORKSPACE' });
      }
      const krId = request.params.id?.trim();
      if (!krId || krId.length > 200) {
        return reply.code(400).send({ error: 'Bad Request', code: 'INVALID_KR_ID' });
      }
      const body = (request.body ?? {}) as { preferredLineKey?: string | null };
      const updated = await inPlanningWorkspace(wsId, (conn) =>
        setCeoOkrPreferredLine(conn, wsId, krId, body.preferredLineKey ? String(body.preferredLineKey).trim() : null),
      );
      if (!updated) {
        return reply.code(404).send({ error: 'Not Found', code: 'KR_NOT_FOUND' });
      }
      return updated;
    });

    // A5.3 版本化每日焦点（逐个生成再汇总 + 规则兜底 + 置信度）
    fastify.get('/ceo/planning/daily-focus/v2', async (request) => {
      const wsId = currentWorkspaceId(request);
      const q = (request.query as Record<string, string | undefined>) ?? {};
      const bundle = await readPlan(wsId, {
        scopeId: q.scopeId ?? null,
        forceRefresh: q.refresh === '1' || q.refresh === 'true',
      });
      return synthesizeDailyFocusReport(bundle);
    });

    // A5.3 推送设置（Webhook 来源优先级与脱敏读取）与立即推送
    fastify.get('/ceo/planning/push/settings', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(422).send({ error: 'Workspace Required', code: 'NO_WORKSPACE' });
      const wsSettings = await readWorkspacePushSettings(db, wsId);
      const resolved = resolvePushDestination({}, wsSettings);
      return {
        source: resolved.source,
        enabled: resolved.enabled,
        webhookMasked: maskWebhookUrl(resolved.webhookUrl),
        hasWorkspaceWebhook: Boolean(wsSettings.webhookUrl),
        chatId: resolved.chatId,
        updatedAt: wsSettings.updatedAt ?? null,
      };
    });

    fastify.put('/ceo/planning/push/settings', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(422).send({ error: 'Workspace Required', code: 'NO_WORKSPACE' });
      const body = (request.body ?? {}) as { webhookUrl?: string | null; chatId?: string | null; enabled?: boolean };
      const saved = await saveWorkspacePushSettings(db, wsId, body);
      const resolved = resolvePushDestination({}, saved);
      return {
        source: resolved.source,
        enabled: resolved.enabled,
        webhookMasked: maskWebhookUrl(resolved.webhookUrl),
        hasWorkspaceWebhook: Boolean(saved.webhookUrl),
        chatId: resolved.chatId,
        updatedAt: saved.updatedAt ?? null,
      };
    });

    fastify.post('/ceo/planning/push/now', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(422).send({ error: 'Workspace Required', code: 'NO_WORKSPACE' });
      const body = (request.body ?? {}) as {
        scopeId?: string | null;
        chatId?: string | null;
        webhookUrl?: string | null;
        dryRun?: boolean;
        humanConfirmed?: boolean;
        confirmationReason?: string | null;
      };
      const wsSettings = await readWorkspacePushSettings(db, wsId);
      const resolved = resolvePushDestination({ webhookUrl: body.webhookUrl, chatId: body.chatId }, wsSettings);
      const bundle = await readPlan(wsId, { scopeId: body.scopeId ?? null });
      const actor = request.auth?.user?.email || request.auth?.user?.id || 'api-key';
      try {
        const result = await pushDailyFocusToFeishu(db, {
          workspaceId: wsId,
          bundle,
          chatId: resolved.chatId,
          webhookUrl: resolved.webhookUrl,
          dryRun: body.dryRun ?? resolved.source === 'none',
          actorId: actor,
          humanConfirmed: Boolean(body.humanConfirmed),
          confirmedBy: body.humanConfirmed ? actor : null,
          confirmationReason: body.confirmationReason ?? null,
          appBaseUrl: process.env.APP_BASE_URL ?? null,
        });
        return { ...result, destinationSource: resolved.source };
      } catch (e) {
        if (e instanceof EgressBlockedError) {
          return reply.code(403).send({ error: 'Egress Blocked', code: e.code, message: e.message, gate: e.gate });
        }
        throw e;
      }
    });

    fastify.put<{ Params: { key: string } }>('/ceo/planning/items/:key', async (request, reply) => {
      const ws = currentWorkspaceId(request);
      if (!ws || ws === NO_WORKSPACE_SENTINEL) return reply.code(403).send({ message: '请先选择工作区' });
      const parsed = agendaCommand.safeParse(request.body);
      if (!parsed.success || request.params.key.length > 350) return reply.code(400).send({ message: '请检查规划事项、负责人和回看日期' });
      try {
        await inPlanningWorkspace(ws, async connection => {
          const plan = await getPlanningBundle(connection, ws, { scopeId: parsed.data.scopeId });
          await saveAgendaItem(connection, ws, request.params.key, parsed.data, plan);
        });
        return { ok: true };
      } catch (error) {
        if (error instanceof AgendaError) return reply.code(error.status).send({ message: error.message });
        throw error;
      }
    });

    fastify.post('/ceo/planning/export', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(422).send({ error: 'Workspace Required', code: 'NO_WORKSPACE' });
      const body = (request.body ?? {}) as {
        scopeId?: string | null;
        humanConfirmed?: boolean;
        confirmationReason?: string | null;
      };
      const bundle = await readPlan(wsId, { scopeId: body.scopeId ?? null });
      const actor = request.auth?.user?.email || request.auth?.user?.id || 'api-key';
      try {
        return await exportPlanningMarkdown(db, {
          workspaceId: wsId,
          bundle,
          actorId: actor,
          humanConfirmed: Boolean(body.humanConfirmed),
          confirmedBy: body.humanConfirmed ? actor : null,
          confirmationReason: body.confirmationReason ?? null,
        });
      } catch (e) {
        if (e instanceof EgressBlockedError) {
          return reply.code(403).send({
            error: 'Egress Blocked',
            code: e.code,
            message: e.message,
            gate: e.gate,
          });
        }
        throw e;
      }
    });

    fastify.post('/ceo/planning/push/feishu', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(422).send({ error: 'Workspace Required', code: 'NO_WORKSPACE' });
      const body = (request.body ?? {}) as {
        scopeId?: string | null;
        chatId?: string | null;
        webhookUrl?: string | null;
        destinationLabel?: string | null;
        dryRun?: boolean;
        humanConfirmed?: boolean;
        confirmationReason?: string | null;
      };
      const bundle = await readPlan(wsId, { scopeId: body.scopeId ?? null });
      const actor = request.auth?.user?.email || request.auth?.user?.id || 'api-key';
      try {
        return await pushDailyFocusToFeishu(db, {
          workspaceId: wsId,
          bundle,
          chatId: body.chatId ?? null,
          webhookUrl: body.webhookUrl ?? null,
          destinationLabel: body.destinationLabel ?? null,
          dryRun: body.dryRun,
          actorId: actor,
          humanConfirmed: Boolean(body.humanConfirmed),
          confirmedBy: body.humanConfirmed ? actor : null,
          confirmationReason: body.confirmationReason ?? null,
          appBaseUrl: process.env.APP_BASE_URL ?? null,
        });
      } catch (e) {
        if (e instanceof EgressBlockedError) {
          return reply.code(403).send({
            error: 'Egress Blocked',
            code: e.code,
            message: e.message,
            gate: e.gate,
          });
        }
        throw e;
      }
    });

    fastify.get('/ceo/planning/egress-audit', async (request) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return { items: [] };
      const q = (request.query as Record<string, string | undefined>) ?? {};
      const items = await listEgressAudit(db, wsId, q.limit ? Number(q.limit) : 30);
      return { items };
    });

    const CONF_TABLE_MAP: Record<string, string> = {
      'mn.commitment': 'mn_commitments',
      'mn.decision': 'mn_decisions',
      'mn.assumption': 'mn_assumptions',
      'mn.question': 'mn_open_questions',
      'mn.risk': 'mn_risks',
      'mn.judgment': 'mn_judgments',
      asset: 'assets',
    };

    fastify.patch('/ceo/planning/confidentiality', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const body = (request.body ?? {}) as { nodeType?: string; id?: string; confidentiality?: string };
      const table = body.nodeType ? CONF_TABLE_MAP[body.nodeType] : undefined;
      if (!table || !body.id || !['public', 'internal', 'secret'].includes(String(body.confidentiality))) {
        return reply.code(400).send({ error: 'Bad Request', code: 'INVALID_CONFIDENTIALITY_INPUT' });
      }
      const res = await dbQuery(
        `UPDATE ${table}
            SET confidentiality = $2
          WHERE id::text = $1
            ${wsId ? `AND workspace_id = $3::uuid` : ''}
          RETURNING id::text AS id, confidentiality`,
        wsId ? [body.id, body.confidentiality, wsId] : [body.id, body.confidentiality],
      );
      if (!res.rows?.[0]) {
        return reply.code(404).send({ error: 'Not Found', code: 'NODE_NOT_FOUND' });
      }
      return { ok: true, node: res.rows[0] };
    });
  };
}

export const v1Routes = createV1Routes();
