// Boardroom · 董事会房间路由
// /api/v1/ceo/boardroom/*
//
// scope 多选支持: query.scopes=id1,id2,id3 → scopeIds: string[]
// 单 scope 兼容: query.scopeId=id → 包成单元素数组

import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { CeoEngine } from '../../CeoEngine.js';
import { ceoWorkspaceGuard } from '../../workspaceGuard.js';
import { currentWorkspaceId } from '../../../../db/repos/withWorkspace.js';
import {
  listDirectors,
  listConcerns,
  getBoardroomDashboard,
  listBriefs,
  hasDraftBrief,
  listPromises,
  listRebuttals,
  createDirector,
  updateDirector,
  deleteDirector,
  createConcern,
  updateConcernStatus,
} from './service.js';
import { getBoardroomHeader } from './header.js';
import { listAnnotations, generateAnnotation } from './annotations-service.js';
import { getLatestConsistency } from './consistencyRun.js';
import { getOnePager, getArchives } from '../compass/service.js';
import { enqueueCeoRun } from '../../pipelines/runQueue.js';
import { signatureViewMeta } from '../viewMeta.js';
import { withFindingKeys } from '../findingStates.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parseScopeIds(query: Record<string, unknown>): string[] | undefined {
  const arr: string[] = [];
  const raw = query.scopes;
  if (typeof raw === 'string' && raw.length > 0) {
    for (const s of raw.split(',')) {
      const t = s.trim();
      if (UUID_RE.test(t)) arr.push(t);
    }
  }
  // 单 scope 兼容
  const single = query.scopeId;
  if (typeof single === 'string' && UUID_RE.test(single) && !arr.includes(single)) {
    arr.push(single);
  }
  return arr.length > 0 ? arr : undefined;
}

export function createBoardroomRouter(engine: CeoEngine): FastifyPluginAsync {
  return async function boardroomRoutes(fastify: FastifyInstance) {
    fastify.addHook('preHandler', ceoWorkspaceGuard);

    fastify.get('/dashboard', async (request) => {
      const wsId = currentWorkspaceId(request);
      const scopeIds = parseScopeIds((request.query ?? {}) as Record<string, unknown>);
      return getBoardroomDashboard(engine.deps, wsId, scopeIds);
    });

    // 页头只显示「前瞻占比」；单独一条查询，不再顺带算计数/分组/承诺（G-B5）
    fastify.get('/header', async (request) => {
      const wsId = currentWorkspaceId(request);
      const scopeIds = parseScopeIds((request.query ?? {}) as Record<string, unknown>);
      const header = await getBoardroomHeader(engine.deps, wsId, scopeIds);
      return { ...header, meta: signatureViewMeta(header) };
    });

    // 口径一致性审查（房间标志 AI 功能 P5-5）：读最新审查；POST 入队重审
    fastify.get('/consistency', async (request) => {
      const wsId = currentWorkspaceId(request);
      const audit = await getLatestConsistency(engine.deps.db, wsId);
      // 每条 finding 带稳定 key，供"知道了 / 暂时别提"（G-F2）
      return { audit: withFindingKeys('boardroom', audit), meta: signatureViewMeta(audit) };
    });

    fastify.post('/consistency/run', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(400).send({ error: 'WORKSPACE_REQUIRED' });
      const { force } = (request.body ?? {}) as { force?: boolean };
      return enqueueCeoRun(engine.deps, {
        axis: 'boardroom-consistency',
        workspaceId: wsId,
        scopeKind: 'library',
        metadata: { source: 'manual', force: force === true },
      });
    });

    fastify.get('/directors', async (request) => {
      const wsId = currentWorkspaceId(request);
      const scopeIds = parseScopeIds((request.query ?? {}) as Record<string, unknown>);
      return listDirectors(engine.deps, wsId, { scopeIds });
    });

    fastify.get('/concerns', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { directorId, status, includeResolved } = (request.query ?? {}) as {
        directorId?: string;
        status?: string;
        includeResolved?: string;
      };
      const scopeIds = parseScopeIds((request.query ?? {}) as Record<string, unknown>);
      return listConcerns(engine.deps, wsId, {
        directorId,
        status,
        scopeIds,
        includeResolved: includeResolved === '1' || includeResolved === 'true',
      });
    });

    fastify.post('/briefs/regenerate', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(400).send({ ok: false, error: 'WORKSPACE_REQUIRED' });
      const { scopeId, scopeIds } = (request.body ?? {}) as { scopeId?: string; scopeIds?: string[] };
      // 多选范围：请求里给了 scopeIds 就用它，否则退回单个 scopeId（老调用方兼容）
      const picked = Array.isArray(scopeIds) && scopeIds.length > 0 ? scopeIds : scopeId ? [scopeId] : [];
      if (picked.some((id) => !UUID_RE.test(id))) {
        return reply.code(400).send({ ok: false, error: 'INVALID_SCOPE_ID' });
      }
      // 一次重新汇编只能落在一个范围：run 的 scope_id 是单值。
      // 静默取第一个会让另外两个范围看起来「已重建」，其实是假的。
      if (picked.length > 1) {
        return reply.code(409).send({
          ok: false,
          error: 'MULTI_SCOPE_REGENERATE_UNSUPPORTED',
          message: `当前选择了 ${picked.length} 个范围；重新汇编一次只能针对一个范围，请先收敛到一个再执行`,
        });
      }
      const scopeIdOne = picked[0] ?? null;
      // 入队前校验：没有 draft brief 时任务只会返回「无 draft brief」，前端无从得知原因
      const hasDraft = await hasDraftBrief(engine.deps, wsId, scopeIdOne);
      if (!hasDraft) {
        return reply.code(409).send({
          ok: false,
          error: 'NO_DRAFT_BRIEF',
          message: '当前范围还没有预读包草稿，无法重新汇编；请先运行一次 boardroom 分析生成草稿',
        });
      }
      const r = await enqueueCeoRun(engine.deps, {
        axis: 'boardroom-brief-toc',
        workspaceId: wsId,
        scopeKind: scopeIdOne ? 'project' : 'library',
        scopeId: scopeIdOne ?? undefined,
        metadata: { source: 'manual', force: true },
      });
      return r;
    });

    fastify.get('/briefs', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { session } = (request.query ?? {}) as { session?: string };
      const scopeIds = parseScopeIds((request.query ?? {}) as Record<string, unknown>);
      return listBriefs(engine.deps, wsId, { scopeIds, session });
    });

    // 一页纸摘要与历史档案已归位至董事会厅（保留 /compass/* 兼容路由）
    fastify.get('/one-pager', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const scopeIds = parseScopeIds((request.query ?? {}) as Record<string, unknown>);
      const data = await getOnePager(engine.deps, wsId, scopeIds);
      if (!data) {
        reply.code(404);
        return { error: 'no-brief-available' };
      }
      return data;
    });

    fastify.get('/archives', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { tab } = (request.query ?? {}) as { tab?: string };
      const scopeIds = parseScopeIds((request.query ?? {}) as Record<string, unknown>);
      return getArchives(engine.deps, wsId, tab === 'drift' ? 'drift' : 'main', scopeIds);
    });

    fastify.get('/promises', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { briefId, focus } = (request.query ?? {}) as { briefId?: string; focus?: string };
      const scopeIds = parseScopeIds((request.query ?? {}) as Record<string, unknown>);
      return listPromises(engine.deps, wsId, { briefId, scopeIds, focus: focus === 'board' ? 'board' : undefined });
    });

    fastify.get('/rebuttals', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { briefId } = (request.query ?? {}) as { briefId?: string };
      const scopeIds = parseScopeIds((request.query ?? {}) as Record<string, unknown>);
      return listRebuttals(engine.deps, wsId, { briefId, scopeIds });
    });

    // ─── 外脑批注 (③ AnnotationsList LLM-backed) ───
    fastify.get('/annotations', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { briefId, limit } = (request.query ?? {}) as { briefId?: string; limit?: string };
      const scopeIds = parseScopeIds((request.query ?? {}) as Record<string, unknown>);
      return listAnnotations(engine.deps, wsId, {
        briefId,
        scopeIds,
        limit: limit ? Number(limit) : undefined,
      });
    });

    // ─── 输入接入层 (Phase 1) ─────────────────────────────────
    fastify.post('/directors', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const body = (request.body ?? {}) as Record<string, any>;
      const r = await createDirector(engine.deps, wsId, body);
      if (!r.ok) { reply.code(400); }
      return r;
    });

    fastify.patch('/directors/:id', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(400).send({ ok: false, error: 'WORKSPACE_REQUIRED' });
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as Record<string, any>;
      const r = await updateDirector(engine.deps, wsId, id, body);
      if (!r.ok) { reply.code(r.error === 'not found' ? 404 : 400); }
      return r;
    });

    fastify.delete('/directors/:id', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(400).send({ ok: false, error: 'WORKSPACE_REQUIRED' });
      const { id } = request.params as { id: string };
      const r = await deleteDirector(engine.deps, wsId, id);
      if (!r.ok) { reply.code(404); }
      return r;
    });

    fastify.post('/concerns', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const body = (request.body ?? {}) as Record<string, any>;
      const r = await createConcern(engine.deps, wsId, body);
      if (!r.ok) { reply.code(400); }
      return r;
    });

    fastify.patch('/concerns/:id/status', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(400).send({ ok: false, error: 'WORKSPACE_REQUIRED' });
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as Record<string, any>;
      const r = await updateConcernStatus(engine.deps, wsId, id, body);
      if (!r.ok) { reply.code(r.error === 'not found' ? 404 : 400); }
      return r;
    });

    fastify.get('/annotation-experts', async request => {
      const { rows } = await engine.deps.db.query(
        `SELECT expert_id,name,domain,persona,method FROM expert_profiles WHERE is_active AND
          ($1::uuid IS NULL OR workspace_id=$1 OR workspace_id IS NULL OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
          ORDER BY name,expert_id`, [currentWorkspaceId(request)]);
      return { experts: rows };
    });

    fastify.post('/annotations/generate', async (request, reply) => {
      const body = (request.body ?? {}) as {
        briefId?: string | null;
        scopeId?: string | null;
        expertId?: string;
        expertName?: string;
        contextHint?: string;
      };
      if (!body.expertId) {
        reply.code(400);
        return { error: '请先选择专家' };
      }
      try {
        const ws = currentWorkspaceId(request);
        if (!ws) return reply.code(400).send({ error: '请选择工作区' });
        const { rows } = await engine.deps.db.query(
          `SELECT name FROM expert_profiles WHERE expert_id=$1 AND is_active AND
           (workspace_id=$2 OR workspace_id IS NULL OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))`, [body.expertId, ws]);
        if (!rows.length) return reply.code(404).send({ error: '当前工作区找不到这位专家，请重新选择' });
        return await generateAnnotation(engine.deps, {
          briefId: body.briefId ?? null,
          scopeId: body.scopeId ?? null,
          expertId: body.expertId,
          expertName: rows[0].name,
          contextHint: body.contextHint,
          workspaceId: currentWorkspaceId(request),
        });
      } catch (e) {
        reply.code(500);
        return { error: (e as Error).message };
      }
    });
  };
}
