// Balcony · 个人房间路由
// /api/v1/ceo/balcony/*

import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { CeoEngine } from '../../CeoEngine.js';
import { currentWorkspaceId } from '../../../../db/repos/withWorkspace.js';
import { ceoWorkspaceGuard } from '../../workspaceGuard.js';
import {
  getBalconyDashboard,
  listReflections,
  enqueueReflectionPrompt,
  upsertReflection,
  getTimeRoi,
  getRoiTrend,
  getReflectionsHistory,
  getSilenceSignals,
  getEchos,
  getSelfPromises,
} from './service.js';
import { getLatestThreeQuestions } from './threeQuestionsRun.js';
import { enqueueCeoRun } from '../../pipelines/runQueue.js';
import { signatureViewMeta } from '../viewMeta.js';
import { planningPeriod } from '../../planning/calendar.js';
import { buildFeishuWeeklyBalconyCard } from '../../planning/feishuPush.js';
import { withFindingKeys } from '../findingStates.js';

export function createBalconyRouter(engine: CeoEngine): FastifyPluginAsync {
  return async function balconyRoutes(fastify: FastifyInstance) {
    fastify.addHook('preHandler', ceoWorkspaceGuard);

    fastify.get('/dashboard', async (request) => {
      const { userId } = (request.query ?? {}) as { userId?: string };
      return getBalconyDashboard(engine.deps, userId, currentWorkspaceId(request));
    });

    // 三个问题（房间标志 AI 功能 P5-6）：读最新苏格拉底三问；POST 入队重新生成
    fastify.get('/three-questions', async (request) => {
      const wsId = currentWorkspaceId(request);
      const audit = await getLatestThreeQuestions(engine.deps.db, wsId);
      // 每条 finding 带稳定 key，供"知道了 / 暂时别提"（G-F2）
      return { audit: withFindingKeys('balcony', audit), meta: signatureViewMeta(audit) };
    });

    fastify.post('/three-questions/run', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(400).send({ error: 'WORKSPACE_REQUIRED' });
      const { force } = (request.body ?? {}) as { force?: boolean };
      return enqueueCeoRun(engine.deps, {
        axis: 'balcony-three-questions',
        workspaceId: wsId,
        scopeKind: 'library',
        metadata: { source: 'manual', force: force === true },
      });
    });

    // 周末/周五阳台反思提醒卡片预览（零外发、不触发 LLM，供飞书主动触达预览）
    fastify.post('/reflection-reminder/preview', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { appBaseUrl } = (request.body ?? {}) as { appBaseUrl?: string | null };
      const audit = await getLatestThreeQuestions(engine.deps.db, wsId);
      const { weekStart } = planningPeriod(new Date().toISOString());
      const questions = Array.isArray(audit?.questions) ? audit.questions : [];
      const card = buildFeishuWeeklyBalconyCard({
        weekStart,
        headline: audit?.headline ?? null,
        questions,
        appBaseUrl: appBaseUrl ?? process.env.APP_PUBLIC_BASE_URL ?? process.env.APP_BASE_URL ?? null,
      });
      return { ok: true, weekStart, questionCount: questions.length, card };
    });

    fastify.get('/reflections', async (request) => {
      const { userId, weekStart } = (request.query ?? {}) as { userId?: string; weekStart?: string };
      return listReflections(engine.deps, { userId, weekStart, workspaceId: currentWorkspaceId(request) });
    });

    fastify.post<{ Params: { id: string } }>('/reflections/:id/prompt', async (request, reply) => {
      const ws = currentWorkspaceId(request);
      if (!ws) return reply.code(400).send({ error: '请先选择工作区' });
      const r = await enqueueReflectionPrompt(engine.deps, ws, request.params.id);
      return r.ok ? r : reply.code(404).send(r);
    });

    fastify.post('/reflections', async (request, reply) => {
      const body = (request.body ?? {}) as Record<string, any>;
      const r = await upsertReflection(engine.deps, { ...body, workspaceId: currentWorkspaceId(request) });
      if (!r.ok) reply.code(400);
      return r;
    });

    fastify.get('/roi', async (request) => {
      const { userId, weekStart } = (request.query ?? {}) as { userId?: string; weekStart?: string };
      return getTimeRoi(engine.deps, { userId, weekStart, workspaceId: currentWorkspaceId(request) });
    });

    // ─── samples-s 对齐：drawer 6 d-block 对应 5 个新 endpoint ───
    fastify.get('/roi-trend', async (request) => {
      const q = (request.query ?? {}) as { userId?: string; weeks?: string };
      return getRoiTrend(engine.deps, {
        userId: q.userId,
        weeks: q.weeks ? Number(q.weeks) : 8,
        workspaceId: currentWorkspaceId(request),
      });
    });

    fastify.get('/reflections-history', async (request) => {
      const q = (request.query ?? {}) as { userId?: string; weeks?: string };
      return getReflectionsHistory(engine.deps, {
        userId: q.userId,
        weeks: q.weeks ? Number(q.weeks) : 12,
        workspaceId: currentWorkspaceId(request),
      });
    });

    fastify.get('/silence-signals', async (request) => {
      const q = (request.query ?? {}) as { days?: string };
      return getSilenceSignals(engine.deps, {
        days: q.days ? Number(q.days) : 30,
        workspaceId: currentWorkspaceId(request),
      });
    });

    fastify.get('/echos', async (request) => {
      const q = (request.query ?? {}) as { weeks?: string };
      return getEchos(engine.deps, {
        weeks: q.weeks ? Number(q.weeks) : 6,
        workspaceId: currentWorkspaceId(request),
      });
    });

    fastify.get('/self-promises', async (request) => {
      const q = (request.query ?? {}) as { userId?: string };
      return getSelfPromises(engine.deps, { userId: q.userId, workspaceId: currentWorkspaceId(request) });
    });
  };
}
