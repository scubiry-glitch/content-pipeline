// War Room · 团队房间路由
// /api/v1/ceo/war-room/*

import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { CeoEngine } from '../../CeoEngine.js';
import { currentWorkspaceId } from '../../../../db/repos/withWorkspace.js';
import { ceoWorkspaceGuard } from '../../workspaceGuard.js';
import { getWarRoomDashboard, getFormationSnapshot, listFormationGaps } from './service.js';
import { listSparks } from './sparks-service.js';
import {
  listSandboxRuns,
  getSandboxRun,
  createSandboxRun,
  startSandboxRun,
  archiveSandboxRun,
} from './sandbox-service.js';
import { getLatestPremortem } from './premortemRun.js';
import { enqueueCeoRun } from '../../pipelines/runQueue.js';
import { signatureViewMeta } from '../viewMeta.js';
import { withFindingKeys } from '../findingStates.js';

export function createWarRoomRouter(engine: CeoEngine): FastifyPluginAsync {
  return async function warRoomRoutes(fastify: FastifyInstance) {
    fastify.addHook('preHandler', ceoWorkspaceGuard);

    fastify.get('/dashboard', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { scopeId } = (request.query ?? {}) as { scopeId?: string };
      return getWarRoomDashboard(engine.deps, wsId, scopeId);
    });

    // 事前验尸（房间标志 AI 功能 P5-4）：读最新验尸；POST 入队重跑
    fastify.get('/premortem', async (request) => {
      const wsId = currentWorkspaceId(request);
      const audit = await getLatestPremortem(engine.deps.db, wsId);
      // 每条 finding 带稳定 key，供"知道了 / 暂时别提"（G-F2）
      return { audit: withFindingKeys('war-room', audit), meta: signatureViewMeta(audit) };
    });

    fastify.post('/premortem/run', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(400).send({ error: 'WORKSPACE_REQUIRED' });
      const { force } = (request.body ?? {}) as { force?: boolean };
      return enqueueCeoRun(engine.deps, {
        axis: 'war-room-premortem',
        workspaceId: wsId,
        scopeKind: 'library',
        metadata: { source: 'manual', force: force === true },
      });
    });

    fastify.get('/formation', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { scopeId, weekStart } = (request.query ?? {}) as {
        scopeId?: string;
        weekStart?: string;
      };
      return getFormationSnapshot(engine.deps, wsId, { scopeId, weekStart });
    });

    fastify.get('/gaps', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { scopeId } = (request.query ?? {}) as { scopeId?: string };
      return listFormationGaps(engine.deps, wsId, scopeId);
    });

    fastify.get('/sparks', async (request) => {
      const wsId = currentWorkspaceId(request);
      const q = (request.query ?? {}) as { seed?: string; limit?: string; scopes?: string };
      const seed = q.seed ? Number(q.seed) : 0;
      const limit = q.limit ? Number(q.limit) : 4;
      const scopeIds = q.scopes
        ? q.scopes.split(',').map((s) => s.trim()).filter(Boolean)
        : undefined;
      return listSparks(engine.deps, wsId, { seed, limit, scopeIds });
    });

    // ─── Sandbox 兵棋推演 ──────────────────────────────────────
    fastify.get('/sandbox', async (request) => {
      const wsId = currentWorkspaceId(request);
      const q = (request.query ?? {}) as { scopes?: string; status?: string; limit?: string };
      const scopeIds = q.scopes
        ? q.scopes.split(',').map((s) => s.trim()).filter(Boolean)
        : undefined;
      return listSandboxRuns(engine.deps, wsId, {
        scopeIds,
        status: (q.status as any) ?? undefined,
        limit: q.limit ? Number(q.limit) : undefined,
      });
    });

    fastify.get('/sandbox/:id', async (request, reply) => {
      const { id } = request.params as { id: string };
      const item = await getSandboxRun(engine.deps, id);
      if (!item) {
        reply.code(404);
        return { error: 'sandbox-not-found' };
      }
      return item;
    });

    fastify.post('/sandbox', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const body = (request.body ?? {}) as {
        topicText?: string;
        scopeId?: string | null;
        sourceSparkId?: string | null;
        seedBranches?: unknown;
        start?: boolean;
      };
      if (!body.topicText || body.topicText.trim().length < 4) {
        reply.code(400);
        return { error: 'topicText-required' };
      }
      try {
        const created = await createSandboxRun(engine.deps, wsId, {
          topicText: body.topicText.trim(),
          scopeId: body.scopeId ?? null,
          sourceSparkId: body.sourceSparkId ?? null,
          seedBranches: body.seedBranches,
          createdBy: 'system',
        });
        if (body.start === true) {
          try {
            const started = await startSandboxRun(engine.deps, created.id);
            return { ...created, status: 'running', generated_run_id: started.runId };
          } catch {
            return { ...created, startError: '推演主题已保存，入队失败。可在详情页重新启动。' };
          }
        }
        return created;
      } catch (e) {
        reply.code(400);
        return { error: (e as Error).message };
      }
    });

    fastify.post('/sandbox/:id/run', async (request, reply) => {
      const { id } = request.params as { id: string };
      try {
        return await startSandboxRun(engine.deps, id);
      } catch (e) {
        const msg = (e as Error).message;
        const notFound = /not found/i.test(msg);
        reply.code(notFound ? 404 : 500);
        return { error: msg };
      }
    });

    fastify.delete('/sandbox/:id', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const { id } = request.params as { id: string };
      try {
        const result = await archiveSandboxRun(engine.deps, wsId, id);
        if (!result.archived) {
          reply.code(404);
          return { error: 'sandbox-not-found' };
        }
        return { ok: true, id };
      } catch (e) {
        reply.code(400);
        return { error: (e as Error).message };
      }
    });
  };
}
