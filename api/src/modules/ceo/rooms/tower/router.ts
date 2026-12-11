// Tower · 协调房间路由
// /api/v1/ceo/tower/*

import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { CeoEngine } from '../../CeoEngine.js';
import { currentWorkspaceId } from '../../../../db/repos/withWorkspace.js';
import { ceoWorkspaceGuard } from '../../workspaceGuard.js';
import {
  getTowerDashboard,
  listCommitmentsByStatus,
  listBlockers,
  getRhythmPulse,
  getPostMeeting,
  getDeficit,
  upsertAttentionAlloc,
} from './service.js';
import { getTeamHeatmap, getPersonalRhythm } from './heatmap-service.js';
import { collectDelayShapeFacts, getLatestDelayShape } from './delayShapeRun.js';
import { buildCommitmentCalendar, buildCommitmentFlow, buildCommitmentFunnel, buildFunnelCohorts } from './delayShape.js';
import { planningDay } from '../../planning/calendar.js';
import { aggregateTimeRoi } from '../../aggregators/time-roi.js';
import { enqueueCeoRun } from '../../pipelines/runQueue.js';
import { signatureViewMeta } from '../viewMeta.js';
import { withFindingKeys } from '../findingStates.js';

export function createTowerRouter(engine: CeoEngine): FastifyPluginAsync {
  return async function towerRoutes(fastify: FastifyInstance) {
    fastify.addHook('preHandler', ceoWorkspaceGuard);

    fastify.get('/dashboard', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { scopeId } = (request.query ?? {}) as { scopeId?: string };
      return getTowerDashboard(engine.deps, wsId, scopeId);
    });

    // 拖延的形状（房间标志 AI 功能 P5-3）：读最新诊断；POST 入队重新诊断
    fastify.get('/delay-shape', async (request) => {
      const wsId = currentWorkspaceId(request);
      const audit = await getLatestDelayShape(engine.deps.db, wsId);
      // 每条 finding 带稳定 key，供"知道了 / 暂时别提"（G-F2）
      return { audit: withFindingKeys('tower', audit), meta: signatureViewMeta(audit) };
    });

    // 承诺漏斗（P6.13 协调房间主图）：承诺账本实时计算，与拖延的形状同一口径，不调模型
    fastify.get('/funnel', async (request) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return { funnel: null };
      const facts = await collectDelayShapeFacts(engine.deps.db, wsId);
      // P6.15：附按会议月份拆开的去向，让漏斗看得出「哪个月的承诺卡在哪」
      return { funnel: buildCommitmentFunnel(facts.commitments), cohorts: buildFunnelCohorts(facts.commitments, planningDay(new Date())) };
    });

    // 承诺进出（P6.13，替换按钟点的团队热力图）：近 8 周（数据少时近 8 个月）新增 / 到期（办结、逾期）
    fastify.get('/commitment-flow', async (request) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return { flow: null };
      const facts = await collectDelayShapeFacts(engine.deps.db, wsId);
      const today = planningDay(new Date());
      // P6.15：加日级日历（星期 × 周热力图）；flow 保留兼容
      return { flow: buildCommitmentFlow(facts.commitments, today), calendar: buildCommitmentCalendar(facts.commitments, today) };
    });

    fastify.post('/delay-shape/run', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(400).send({ error: 'WORKSPACE_REQUIRED' });
      const { force } = (request.body ?? {}) as { force?: boolean };
      return enqueueCeoRun(engine.deps, {
        axis: 'tower-delay-shape',
        workspaceId: wsId,
        scopeKind: 'library',
        metadata: { source: 'manual', force: force === true },
      });
    });

    fastify.get('/commitments', async (request) => {
      const wsId = currentWorkspaceId(request);
      const q = (request.query ?? {}) as { scopeId?: string; status?: string; windowDays?: string; includeHistory?: string };
      return listCommitmentsByStatus(engine.deps, wsId, {
        scopeId: q.scopeId,
        status: q.status,
        windowDays: q.windowDays ? Number(q.windowDays) : undefined,
        includeHistory: q.includeHistory === '1' || q.includeHistory === 'true',
      });
    });

    fastify.get('/blockers', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { scopeId } = (request.query ?? {}) as { scopeId?: string };
      return listBlockers(engine.deps, wsId, scopeId);
    });

    fastify.get('/pulse', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { scopeId, weeks } = (request.query ?? {}) as { scopeId?: string; weeks?: string };
      return getRhythmPulse(engine.deps, wsId, { scopeId, weeks: weeks ? Number(weeks) : 8 });
    });

    fastify.get('/heatmap', async (request) => {
      const wsId = currentWorkspaceId(request);
      const q = (request.query ?? {}) as { scopes?: string; weekStart?: string };
      const scopeIds = q.scopes ? q.scopes.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
      return getTeamHeatmap(engine.deps, wsId, { scopeIds, weekStart: q.weekStart });
    });

    fastify.get('/personal-rhythm', async (request) => {
      const q = (request.query ?? {}) as { userId?: string; weekStart?: string };
      return getPersonalRhythm(engine.deps, {
        userId: q.userId,
        weekStart: q.weekStart,
        workspaceId: currentWorkspaceId(request),
      });
    });

    // ─── samples-s 对齐 ─────────────────────────────────────────
    fastify.get('/post-meeting', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { scopeId } = (request.query ?? {}) as { scopeId?: string };
      return getPostMeeting(engine.deps, wsId, scopeId);
    });

    fastify.get('/deficit', async (request) => {
      const { userId } = (request.query ?? {}) as { userId?: string };
      return getDeficit(engine.deps, { userId, workspaceId: currentWorkspaceId(request) });
    });

    fastify.post('/deficit/refresh', async (request) => {
      const wsId = currentWorkspaceId(request);
      const { userId } = (request.body ?? {}) as { userId?: string };
      const agg = await aggregateTimeRoi(engine.deps, userId ?? 'system', wsId);
      const deficit = await getDeficit(engine.deps, { userId, workspaceId: wsId });
      return { ok: true, ...agg, deficit };
    });

    // ─── 输入接入层 (Phase 1) ─────────────────────────────────
    fastify.post('/attention-alloc', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const body = (request.body ?? {}) as Record<string, any>;
      const r = await upsertAttentionAlloc(engine.deps, wsId, body);
      if (!r.ok) { reply.code(400); }
      return r;
    });
  };
}
