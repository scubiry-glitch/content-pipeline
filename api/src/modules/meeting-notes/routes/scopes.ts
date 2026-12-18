import { ReviewError } from '../scope/decision.js';
import { reviewWritesEnabled } from '../../../config/scopeReview.js';
import { registerBindings } from './scopeBindings.js';
import { registerCommitmentAxes } from './continuity.js';
import { registerFollowRoutes } from './scopeFollow.js';
import { registerReviewRoutes } from './scopeReview.js';
// api/src/modules/meeting-notes/routes/scopes.ts
// Scope 域子路由骨架（ADR-006 P2.1，新 Scope 端点落在此处，router.ts 只出不进）
// ADR-006 阶段 2b：分组建议——会议库「待确认建议」的列表、统计、刷新、采纳、驳回。

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../../../middleware/auth.js';
import { requireWorkspaceId, withWorkspaceTx } from '../../../kernel/workspace/index.js';
import {
  SuggestionError,
  pendingChoices,
  replacementScopes,
  replaceScopeSuggestion,
  decideSuggestionBatch,
  acceptScopeSuggestion,
  listScopeSuggestions,
  rejectScopeSuggestion,
  scopeSuggestionStats,
} from '../scope/suggestRepository.js';
import { enqueueScopeFeedback, refreshWorkspaceSuggestions } from '../scope/suggestTriggers.js';
import type { DatabaseAdapter } from '../types.js';
import { ScopeService } from '../scope/scopeService.js';
import { listCandidates, decideCandidate, refreshCandidates, verdict } from '../scope/candidates.js';
import { UUID_RE, type MeetingNotesRouteCtx } from './context.js';

const uuid = z.string().regex(UUID_RE);
const listQuery = z.object({
  state: z.enum(['pending', 'accepted', 'rejected']).default('pending'),
  kind: z.enum(['project', 'client']).optional(),
  meetingId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
const refreshBody = z.object({ meetingIds: z.array(uuid).min(1).max(500).optional() }).strict();
const ERROR_STATUS: Record<string, number> = {
  NOT_FOUND: 404,
  NOT_PENDING: 409,
  SCOPE_ARCHIVED: 409,
  INVALID_TARGET: 422,
  PROJECT_CONFLICT: 409,
};

function fail(reply: FastifyReply, e: unknown) {
  if (e instanceof ReviewError) return reply.code(e.status).send({ code: e.code, message: '会议归属已变化，请重新核对' });
  if (e instanceof z.ZodError) return reply.status(400).send({ error: 'Bad Request', issues: e.issues });
  if (e instanceof SuggestionError)
    return reply.status(ERROR_STATUS[e.code] ?? 400).send({ error: e.message, code: e.code });
  throw e;
}

export function registerScopesRoutes(fastify: FastifyInstance, { engine }: MeetingNotesRouteCtx): void {
  registerReviewRoutes(fastify, { engine });
  registerFollowRoutes(fastify, { engine });
  registerCommitmentAxes(fastify, { engine });
  registerBindings(fastify, { engine });
  const db = engine.deps.db;
  const transaction = db.withWorkspace ?? withWorkspaceTx;
  // Serialize with reconciliation before taking any membership or scope row locks.
  function decide<T>(ws: string, apply: (tx: DatabaseAdapter) => Promise<T>, changed = (_result: T) => true) {
    return transaction(ws, async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['scope-automation:' + ws]);
      const result = await apply(tx);
      if (changed(result)) await enqueueScopeFeedback(tx, ws);
      return result;
    });
  }
  const userOf = (id: unknown) => (typeof id === 'string' && UUID_RE.test(id) ? id : null);

  fastify.get('/scope-candidates', { preHandler: authenticate }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ws = requireWorkspaceId(request, reply);
    if (!ws) return reply;
    return withWorkspaceTx(ws, async (tx) => ({ items: (await listCandidates(tx, ws)).rows }));
  });
  fastify.post('/scope-candidates/refresh', { preHandler: authenticate }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ws = requireWorkspaceId(request, reply);
    if (!ws) return reply;
    // 手动重算：抽取受每日上限约束，没新会议时只重新聚合；模型中途失败以 error 字段返回，不整条失败
    return refreshCandidates(ws, engine.deps);
  });
  fastify.post('/scope-candidates/:id/decide', { preHandler: authenticate }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ws = requireWorkspaceId(request, reply);
    if (!ws) return reply;
    try {
      const id = uuid.parse((request.params as { id: string }).id);
      const input = verdict.parse(request.body);
      const actor = userOf(request.auth?.user?.id);
      if ((input.action === 'create' || input.action === 'alias') && (!actor || !reviewWritesEnabled()))
        return reply.code(403).send({ message: '当前不可写入会议归属' });
      const ok = await decideCandidate(ws, id, input, engine.deps, undefined, actor ?? undefined);
      return ok ? { ok: true, ...(ok === true ? {} : ok) } : reply.code(409).send({ message: '候选或目标分组已变更，请刷新' });
    } catch (e) {
      return fail(reply, e);
    }
  });

  fastify.get('/scope-suggestions', { preHandler: authenticate }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ws = requireWorkspaceId(request, reply);
    if (!ws) return reply;
    try {
      const q = listQuery.parse(request.query ?? {});
      return await listScopeSuggestions(db, ws, q);
    } catch (e) {
      return fail(reply, e);
    }
  });

  fastify.get('/scope-suggestions/selection', { preHandler: authenticate }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ws = requireWorkspaceId(request, reply);
    if (!ws) return reply;
    return { items: await pendingChoices(db, ws) };
  });

  fastify.get('/scope-suggestions/targets', { preHandler: authenticate }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ws = requireWorkspaceId(request, reply);
    if (!ws) return reply;
    try {
      const { kind } = z.object({ kind: z.enum(['project', 'client']) }).parse(request.query);
      return { items: await replacementScopes(db, ws, kind) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  fastify.post('/scope-suggestions/batch', { preHandler: authenticate }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ws = requireWorkspaceId(request, reply);
    if (!ws) return reply;
    try {
      const { ids, action } = z
        .object({ ids: z.array(uuid).min(1).max(50), action: z.enum(['accept', 'reject']) })
        .strict()
        .parse(request.body);
      return await decide(
        ws,
        (tx) =>
          decideSuggestionBatch(
            tx,
            new ScopeService({ ...engine.deps, db: tx }),
            ws,
            [...new Set(ids)],
            action,
            userOf(request.auth?.user?.id),
          ),
        (result) => result.processed > 0,
      );
    } catch (e) {
      return fail(reply, e);
    }
  });

  fastify.post('/scope-suggestions/:id/replace', { preHandler: authenticate }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ws = requireWorkspaceId(request, reply);
    if (!ws) return reply;
    try {
      const id = uuid.parse((request.params as { id: string }).id);
      const { scopeId } = z.object({ scopeId: uuid }).strict().parse(request.body);
      return await decide(ws, (tx) =>
        replaceScopeSuggestion(
          tx,
          new ScopeService({ ...engine.deps, db: tx }),
          ws,
          id,
          userOf(request.auth?.user?.id),
          scopeId,
        ),
      );
    } catch (e) {
      return fail(reply, e);
    }
  });

  fastify.get('/scope-suggestions/stats', { preHandler: authenticate }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ws = requireWorkspaceId(request, reply);
    if (!ws) return reply;
    return scopeSuggestionStats(db, ws);
  });

  fastify.post('/scope-suggestions/refresh', { preHandler: authenticate }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ws = requireWorkspaceId(request, reply);
    if (!ws) return reply;
    try {
      const { meetingIds } = refreshBody.parse(request.body ?? {});
      const { rows: _rows, ...counts } = await refreshWorkspaceSuggestions(ws, { source: 'manual', meetingIds });
      return {
        ...counts,
        meta: {
          source: 'staged',
          freshness: new Date().toISOString(),
          display_state: counts.meetings ? 'ok' : 'empty',
        },
      };
    } catch (e) {
      return fail(reply, e);
    }
  });

  for (const action of ['accept', 'reject'] as const) {
    fastify.post(`/scope-suggestions/:id/${action}`, { preHandler: authenticate }, async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const ws = requireWorkspaceId(request, reply);
      if (!ws) return reply;
      try {
        const id = uuid.parse((request.params as { id?: string }).id);
        const user = userOf(request.auth?.user?.id);
        const suggestion = await decide(ws, (tx) =>
          action === 'accept'
            ? acceptScopeSuggestion(tx, new ScopeService({ ...engine.deps, db: tx }), ws, id, user)
            : rejectScopeSuggestion(tx, ws, id, user),
        );
        return { suggestion };
      } catch (e) {
        return fail(reply, e);
      }
    });
  }
}
