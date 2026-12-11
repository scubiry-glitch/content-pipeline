// Compass · 方向房间路由
// /api/v1/ceo/compass/*

import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { CeoEngine } from '../../CeoEngine.js';
import { ceoWorkspaceGuard } from '../../workspaceGuard.js';
import { currentWorkspaceId } from '../../../../db/repos/withWorkspace.js';
import {
  listStrategicLines,
  listStrategicEchos,
  getAttentionAlloc,
  getCompassDashboard,
  recomputeAlignment,
  getAstrolabe,
  getTimePie,
  getDriftRadar,
  getOnePager,
  getArchives,
  createStrategicLine,
  updateStrategicLine,
  deleteStrategicLine,
  promoteToMainline,
  archiveStrategicLine,
  archiveInactiveMainlines,
  restoreStrategicLine,
} from './service.js';
import { getProjectAtlas } from './atlas.js';
import { getAtlasMilestones, getAtlasEchoes, getAtlasTensionGrid, getAtlasTensionRecords } from './atlasEvidence.js';
import { readLineTargets, saveLineTargets } from './lineTargets.js';
import { getLatestSayDo } from './sayDoRun.js';
import { enqueueCeoRun } from '../../pipelines/runQueue.js';
import { signatureViewMeta } from '../viewMeta.js';
import { withFindingKeys } from '../findingStates.js';

export function createCompassRouter(engine: CeoEngine): FastifyPluginAsync {
  return async function compassRoutes(fastify: FastifyInstance) {
    fastify.addHook('preHandler', ceoWorkspaceGuard);

    fastify.get('/dashboard', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { scopeId } = (request.query ?? {}) as { scopeId?: string };
      return getCompassDashboard(engine.deps, wsId, scopeId);
    });

    // 言行对账（房间标志 AI 功能 P5-1）：读最新结果；POST 入队重新对账（force 跳过指纹）
    fastify.get('/say-do', async (request) => {
      const wsId = currentWorkspaceId(request);
      const audit = await getLatestSayDo(engine.deps.db, wsId);
      // 每条 finding 带稳定 key，供"知道了 / 暂时别提"（G-F2）
      return { audit: withFindingKeys('compass', audit), meta: signatureViewMeta(audit) };
    });

    fastify.post('/say-do/run', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(400).send({ error: 'WORKSPACE_REQUIRED' });
      const { force } = (request.body ?? {}) as { force?: boolean };
      return enqueueCeoRun(engine.deps, {
        axis: 'compass-say-do', workspaceId: wsId, scopeKind: 'library',
        metadata: { source: 'manual', force: force === true },
      });
    });

    fastify.get('/lines', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { scopeId, kind } = (request.query ?? {}) as { scopeId?: string; kind?: string };
      return listStrategicLines(engine.deps, wsId, { scopeId, kind });
    });

    fastify.get('/line-targets', async (request, reply) => {
      const ws = currentWorkspaceId(request);
      if (!ws) return reply.code(403).send({ error: '请先选择工作区。' });
      const plan = await readLineTargets(engine.deps.db, ws);
      return plan ?? reply.code(403).send({ error: '请先选择工作区。' });
    });

    fastify.put('/line-targets', async (request, reply) => {
      const ws = currentWorkspaceId(request);
      if (!ws) return reply.code(403).send({ error: '请先选择工作区。' });
      const result = await saveLineTargets(engine.deps.db, ws, request.body ?? {});
      if (!result.ok) reply.code(result.status ?? 400);
      return result;
    });

    fastify.get('/echos', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { lineId, lineIds } = (request.query ?? {}) as { lineId?: string; lineIds?: string };
      // lineIds=a,b,c 批量（Compass Sankey 一次取齐，替代逐条请求）
      const ids = (lineIds ?? '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 200);
      return listStrategicEchos(engine.deps, wsId, { lineId, lineIds: ids });
    });

    fastify.get('/attention', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { scopeId, weekStart } = (request.query ?? {}) as { scopeId?: string; weekStart?: string };
      return getAttentionAlloc(engine.deps, wsId, { scopeId, weekStart });
    });

    fastify.post('/recompute', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { scopeId } = (request.query ?? {}) as { scopeId?: string };
      return recomputeAlignment(engine.deps, wsId, scopeId);
    });

    // Project Atlas 子房间 — 项目星图 + 危险榜
    fastify.get('/atlas', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { scopeId } = (request.query ?? {}) as { scopeId?: string };
      return getProjectAtlas(engine.deps, wsId, scopeId);
    });

    fastify.get('/atlas/milestones', request => getAtlasMilestones(engine.deps.db, currentWorkspaceId(request)));
    fastify.get('/atlas/echoes', request => getAtlasEchoes(engine.deps.db, currentWorkspaceId(request)));
    fastify.get('/atlas/tensions', request => getAtlasTensionGrid(engine.deps.db, currentWorkspaceId(request)));
    fastify.get<{ Querystring: { projectId?: string; personId?: string } }>('/atlas/tensions/records', {
      schema: { querystring: {
        type: 'object',
        properties: { projectId: { type: 'string', format: 'uuid' }, personId: { type: 'string', format: 'uuid' } },
        dependencies: { projectId: ['personId'], personId: ['projectId'] },
      } },
    }, request => {
      const { projectId, personId } = request.query;
      return getAtlasTensionRecords(engine.deps.db, currentWorkspaceId(request), projectId && personId ? { projectId, personId } : undefined);
    });

    // ─── samples-s 对齐：5 个新 GET endpoint ───────────────────
    fastify.get('/astrolabe', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { scopeId } = (request.query ?? {}) as { scopeId?: string };
      return getAstrolabe(engine.deps, wsId, scopeId);
    });

    fastify.get('/time-pie', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { scopeId } = (request.query ?? {}) as { scopeId?: string };
      return getTimePie(engine.deps, wsId, scopeId ? [scopeId] : undefined);
    });

    fastify.get('/drift-radar', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { scopeId } = (request.query ?? {}) as { scopeId?: string };
      return getDriftRadar(engine.deps, wsId, scopeId);
    });

    fastify.get('/one-pager', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const { scopeId } = (request.query ?? {}) as { scopeId?: string };
      const data = await getOnePager(engine.deps, wsId, scopeId ? [scopeId] : undefined);
      if (!data) {
        reply.code(404);
        return { error: 'no-brief-available' };
      }
      return data;
    });

    fastify.get('/archives', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { scopeId, tab } = (request.query ?? {}) as { scopeId?: string; tab?: string };
      const t = tab === 'drift' ? 'drift' : 'main';
      return getArchives(engine.deps, wsId, t, scopeId ? [scopeId] : undefined);
    });

    // ─── 输入与主线维护层 ─────────────────────────────────
    fastify.post('/lines', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const body = (request.body ?? {}) as Record<string, any>;
      const r = await createStrategicLine(engine.deps, wsId, body);
      if (!r.ok) { reply.code(400); }
      return r;
    });

    fastify.post('/lines/promote', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const body = (request.body ?? {}) as { name?: string; scopeId?: string | null; description?: string | null };
      const r = await promoteToMainline(engine.deps, wsId, body);
      if (!r.ok) { reply.code(400); }
      return r;
    });

    fastify.post('/lines/archive-inactive', async (request, reply) => {
      const workspaceId = currentWorkspaceId(request);
      if (!workspaceId) return reply.code(403).send({ error: '请先选择工作区' });
      const { ids } = (request.body ?? {}) as { ids?: unknown };
      if (!Array.isArray(ids) || !ids.length || !ids.every(id => typeof id === 'string')) {
        return reply.code(400).send({ error: '请选择要归档的主线' });
      }
      return archiveInactiveMainlines(engine.deps, workspaceId, ids);
    });

    fastify.post('/lines/:id/archive', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const { id } = request.params as { id: string };
      const r = await archiveStrategicLine(engine.deps, wsId, id);
      if (!r.ok) { reply.code(404); }
      return r;
    });

    fastify.post('/lines/:id/restore', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const { id } = request.params as { id: string };
      const r = await restoreStrategicLine(engine.deps, wsId, id);
      if (!r.ok) { reply.code(404); }
      return r;
    });

    fastify.patch('/lines/:id', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as Record<string, any>;
      const r = await updateStrategicLine(engine.deps, id, { ...body, workspaceId: wsId });
      if (!r.ok) { reply.code(r.error === 'not found' ? 404 : 400); }
      return r;
    });

    fastify.delete('/lines/:id', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const { id } = request.params as { id: string };
      const r = await deleteStrategicLine(engine.deps, id, wsId);
      if (!r.ok) { reply.code(404); }
      return r;
    });
  };
}
