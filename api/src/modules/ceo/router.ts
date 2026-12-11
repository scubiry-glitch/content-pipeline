// CEO Module — Fastify 路由 (薄层)
// 子路由按房间 + 全局 (panorama / brain) 拆分

import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { CeoEngine } from './CeoEngine.js';
import { createCompassRouter } from './rooms/compass/router.js';
import { createBoardroomRouter } from './rooms/boardroom/router.js';
import { createTowerRouter } from './rooms/tower/router.js';
import { createWarRoomRouter } from './rooms/war-room/router.js';
import { createSituationRouter } from './rooms/situation/router.js';
import { createBalconyRouter } from './rooms/balcony/router.js';
import { createPanoramaRouter } from './panorama/router.js';
import { createBrainRouter } from './brain/router.js';
import { createPeopleAgentsRouter } from './rooms/people-agents/router.js';
import { getRecommendedScopes, getDefaultScopes } from './recommendation/service.js';
import { ceoWorkspaceGuard } from './workspaceGuard.js';
import { listCeoL4Dirty } from './l4/dirty.js';
import { getCeoKnowledgeBrief } from '../content-library/index.js';
import { currentWorkspaceId } from '../../db/repos/withWorkspace.js';
import { getRoomFreshness } from './rooms/freshness.js';
import { FLAGSHIP_ROOM_SPECS, getRoomsPulse } from './rooms/pulse.js';
import { listFindingStates, parseFindingStateInput, setFindingState } from './rooms/findingStates.js';
import { enqueueCeoRun } from './pipelines/runQueue.js';
import { authenticate } from '../../middleware/auth.js';
import { getCeoIdentity, listIdentityCandidates, saveCeoIdentity } from './shared/identity.js';

export function createRouter(engine: CeoEngine): FastifyPluginAsync {
  return async function ceoRoutes(fastify: FastifyInstance) {
    // 必须先 authenticate 才能让 currentWorkspaceId 拿到 request.auth.workspace.id;
    // 没这条钩子时 request.auth=undefined → currentWorkspaceId 返回 null →
    // wsFilterClause 走 IS NULL 分支 → 看全表(包含其他 ws 的数据). 必须放在
    // ceoWorkspaceGuard 之前, 否则 guard 也读不到 wsId 退化为放行.
    fastify.addHook('preHandler', authenticate);
    fastify.addHook('preHandler', ceoWorkspaceGuard);

    fastify.get('/health', async () => engine.health());

    fastify.get('/dashboard', async (request) => {
      const { scopeId } = (request.query ?? {}) as { scopeId?: string };
      return engine.buildDashboard(scopeId);
    });

    // 推荐 scope (动态评分) — 按素材丰富度排序
    // GET /api/v1/ceo/recommended-scopes?limit=3&minScore=1
    fastify.get('/recommended-scopes', async (request) => {
      const q = (request.query ?? {}) as { limit?: string; minScore?: string };
      return getRecommendedScopes(engine.deps, currentWorkspaceId(request), {
        limit: q.limit ? Number(q.limit) : undefined,
        minScore: q.minScore ? Number(q.minScore) : undefined,
      });
    });

    // L4 dirty（ADR-005 G4.3）— relation.changed 之后需要重新生成的 CEO 命名生成项
    // GET /api/v1/ceo/l4/dirty?scopeId=<uuid>  → { items: [{ scopeId, axis, room, dirtyAt, reason, markCount }] }
    fastify.get('/l4/dirty', async (request) => {
      const { scopeId } = (request.query ?? {}) as { scopeId?: string };
      try {
        const items = await listCeoL4Dirty(engine.deps.db, {
          workspaceId: currentWorkspaceId(request),
          scopeId: scopeId && /^[0-9a-f-]{36}$/i.test(scopeId) ? scopeId : null,
        });
        return { items };
      } catch {
        return { items: [] }; // 011 迁移未执行
      }
    });

    // App 2 知识简报（ADR-006 P5.3）：能力空洞 + 外部佐证 + 专家反馈闭环
    // GET /api/v1/ceo/knowledge-brief?scopeId=<uuid>&terms=a,b
    fastify.get('/knowledge-brief', async (request, reply) => {
      const workspaceId = currentWorkspaceId(request);
      if (!workspaceId) return reply.code(403).send({ message: '请选择工作区' });
      const q = (request.query ?? {}) as { scopeId?: string; terms?: string };
      return getCeoKnowledgeBrief(engine.deps.db as any, workspaceId, {
        scopeId: q.scopeId && /^[0-9a-f-]{36}$/i.test(q.scopeId) ? q.scopeId : null,
        terms: q.terms ? q.terms.split(',').slice(0, 5) : [],
      });
    });

    // 房间数据新鲜度：各房间关键表最新写入时间（页头"数据截至 X"）
    // GET /api/v1/ceo/rooms/freshness
    fastify.get('/rooms/freshness', async (request) => {
      return getRoomFreshness(engine.deps.db, currentWorkspaceId(request));
    });

    // 六房间实时脉冲总览（6 个标志 AI 功能最新结论 + 真实六棱镜分 + 本周规划台状态；零 LLM）
    fastify.get('/rooms/pulse', async (request) => {
      return getRoomsPulse(engine.deps.db, currentWorkspaceId(request));
    });

    // finding 用户状态：知道了 / 暂时别提（审计 §12 G-F2）。严格按工作区，无工作区返回 400。
    // GET /api/v1/ceo/rooms/finding-states?room=tower
    fastify.get('/rooms/finding-states', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(400).send({ error: 'WORKSPACE_REQUIRED' });
      const { room } = (request.query ?? {}) as { room?: string };
      return { items: await listFindingStates(engine.deps.db, wsId, { room: room || undefined }) };
    });

    // PUT /api/v1/ceo/rooms/finding-states/:key  body { room, state: 'acked' | 'snoozed' | 'clear' }
    fastify.put('/rooms/finding-states/:key', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(400).send({ error: 'WORKSPACE_REQUIRED' });
      let input;
      try {
        input = parseFindingStateInput((request.params as { key: string }).key, request.body);
      } catch (e) {
        return reply.code(400).send({ error: e instanceof Error ? e.message : 'INVALID_INPUT' });
      }
      return { ok: true, item: await setFindingState(engine.deps.db, wsId, input) };
    });

    // 一键刷新全部 6 个房间标志 AI（输入指纹不变自动 0 调用跳过，force=true 强制重算）
    fastify.post('/rooms/pulse/refresh', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(400).send({ error: 'WORKSPACE_REQUIRED' });
      const { force } = (request.body ?? {}) as { force?: boolean };
      const results = [];
      for (const spec of FLAGSHIP_ROOM_SPECS) {
        const r = await enqueueCeoRun(engine.deps, {
          axis: spec.axis,
          workspaceId: wsId,
          scopeKind: 'library',
          metadata: { source: 'pulse-refresh', force: force === true },
        });
        results.push({ room: spec.room, axis: spec.axis, ok: r.ok, runId: r.runId });
      }
      return { ok: results.some((r) => r.ok), enqueued: results.filter((r) => r.ok).length, items: results };
    });

    // 默认 scope — 优先 CEO_PREFERRED_SCOPES 名字精确匹配，回退动态评分
    // GET /api/v1/ceo/default-scopes
    fastify.get('/default-scopes', async (request) => {
      return getDefaultScopes(engine.deps, currentWorkspaceId(request));
    });

    // "我是谁" 个人身份绑定 — 显式指定当前工作区对应的会议人物，不再靠发言次数盲猜
    // GET /api/v1/ceo/settings/identity
    fastify.get('/settings/identity', async (request) => {
      const wsId = currentWorkspaceId(request);
      const [identity, candidates] = await Promise.all([
        getCeoIdentity(engine.deps.db, wsId),
        listIdentityCandidates(engine.deps.db, wsId),
      ]);
      return { ...identity, candidates };
    });

    // PUT /api/v1/ceo/settings/identity { selfPersonId: string | null }
    fastify.put('/settings/identity', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      if (!wsId) return reply.code(400).send({ ok: false, error: 'WORKSPACE_REQUIRED' });
      const body = (request.body ?? {}) as { selfPersonId?: string | null };
      const r = await saveCeoIdentity(engine.deps.db, wsId, body.selfPersonId ?? null);
      if (!r.ok) return reply.code(400).send(r);
      return r;
    });

    // 批量分析填充 — 对一组 scope 入队 g2/g3/g4/g5 全部任务
    // POST /api/v1/ceo/scopes/fill-all { scopeIds: ['<uuid>'], axes?: ['g2','g3','g4','g5'] }
    // 返回每个 scope 的 runId 列表，用于前端追踪进度
    fastify.post('/scopes/fill-all', async (request, reply) => {
      const body = (request.body ?? {}) as { scopeIds?: string[]; axes?: string[] };
      const ids = Array.isArray(body.scopeIds) ? body.scopeIds.filter((x) => typeof x === 'string') : [];
      if (ids.length === 0) {
        reply.code(400);
        return { ok: false, error: 'scopeIds[] required' };
      }
      const axes = Array.isArray(body.axes) && body.axes.length > 0
        ? body.axes.filter((a) => typeof a === 'string')
        : ['g2', 'g3', 'g4', 'g5']; // 默认: 跳过 g1 (它由 mn ingest 触发)
      const wsId = currentWorkspaceId(request);
      const results: Array<{ scopeId: string; axis: string; ok: boolean; runId?: string; error?: string }> = [];
      for (const scopeId of ids) {
        for (const axis of axes) {
          try {
            const r = await engine.enqueueRun({
              axis,
              scopeKind: 'project',
              scopeId,
              workspaceId: wsId,
              metadata: { source: 'fill-all', triggeredAt: new Date().toISOString() },
            });
            results.push({ scopeId, axis, ok: r.ok, runId: r.runId });
          } catch (e) {
            results.push({ scopeId, axis, ok: false, error: (e as Error).message });
          }
        }
      }
      const total = results.length;
      const enqueued = results.filter((r) => r.ok).length;
      return { ok: enqueued > 0, total, enqueued, items: results };
    });

    // 房间子路由
    await fastify.register(createCompassRouter(engine), { prefix: '/compass' });
    await fastify.register(createBoardroomRouter(engine), { prefix: '/boardroom' });
    await fastify.register(createTowerRouter(engine), { prefix: '/tower' });
    await fastify.register(createWarRoomRouter(engine), { prefix: '/war-room' });
    await fastify.register(createSituationRouter(engine), { prefix: '/situation' });
    await fastify.register(createBalconyRouter(engine), { prefix: '/balcony' });
    await fastify.register(createPanoramaRouter(engine), { prefix: '/panorama' });
    await fastify.register(createBrainRouter(engine), { prefix: '/brain' });
    await fastify.register(createPeopleAgentsRouter(engine), { prefix: '/people' });

    // 手动入队接口
    // axis 接受语义化命名 (room-action, e.g. 'warroom-sandbox') 或 legacy 'g1'..'g5'
    const AXIS_RE = /^[a-z][a-z0-9_-]{0,63}$/;
    fastify.post('/runs/enqueue', async (request) => {
      const body = (request.body ?? {}) as Record<string, any>;
      const axis = body.axis as string;
      if (typeof axis !== 'string' || !AXIS_RE.test(axis)) {
        return { ok: false, error: 'axis must match /^[a-z][a-z0-9_-]{0,63}$/' };
      }
      return engine.enqueueRun({
        axis,
        scopeKind: body.scopeKind,
        scopeId: body.scopeId,
        workspaceId: currentWorkspaceId(request),
        metadata: body.metadata,
      });
    });

    // R3-2 — SSE 流式进度
    // GET /api/v1/ceo/runs/:runId/stream → text/event-stream
    // 每 500ms 查 mn_runs 一次, push event; 终态后 done event 关闭
    // 超时 60s 自动关闭 (避免连接泄漏)
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    fastify.get('/runs/:runId/stream', async (request, reply) => {
      const { runId } = request.params as { runId: string };
      if (!UUID_RE.test(runId)) {
        reply.status(400);
        return { error: 'invalid runId' };
      }

      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no', // Nginx: 关 buffer
      });

      let closed = false;
      const cleanup = () => {
        if (!closed) {
          closed = true;
          try { reply.raw.end(); } catch { /* ignore */ }
        }
      };
      request.raw.on('close', cleanup);
      request.raw.on('error', cleanup);

      const startedAt = Date.now();
      const TIMEOUT_MS = 60_000;
      const POLL_MS = 500;

      const tick = async () => {
        if (closed) return;
        if (Date.now() - startedAt > TIMEOUT_MS) {
          try {
            reply.raw.write(`event: timeout\ndata: ${JSON.stringify({ ok: false })}\n\n`);
          } catch { /* ignore */ }
          cleanup();
          return;
        }
        try {
          const r = await engine.deps.db.query(
            `SELECT id::text, module, axis, state, triggered_by, preset, progress_pct,
                    cost_tokens, cost_ms, error_message, started_at, finished_at, created_at,
                    metadata
               FROM mn_runs WHERE id = $1::uuid AND module = 'ceo' AND ($2::uuid IS NULL OR workspace_id = $2::uuid)`,
            [runId, currentWorkspaceId(request)],
          );
          if (r.rows.length === 0) {
            reply.raw.write(`event: not-found\ndata: ${JSON.stringify({ runId })}\n\n`);
            cleanup();
            return;
          }
          const row = r.rows[0];
          reply.raw.write(`event: progress\ndata: ${JSON.stringify(row)}\n\n`);
          if (['succeeded', 'failed', 'cancelled'].includes(row.state)) {
            reply.raw.write(`event: done\ndata: ${JSON.stringify({ state: row.state })}\n\n`);
            cleanup();
            return;
          }
        } catch (e) {
          reply.raw.write(`event: error\ndata: ${JSON.stringify({ error: (e as Error).message })}\n\n`);
        }
        if (!closed) setTimeout(tick, POLL_MS);
      };
      tick();
    });
  };
}
