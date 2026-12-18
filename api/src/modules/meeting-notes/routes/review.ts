// api/src/modules/meeting-notes/routes/review.ts
// 复核子路由：未解析人名、待确认 L2 关系、人物去重合并与撤销（ADR-006 P2.1 / ADR-005 G2.4）

import { registerSpeakerAdvice } from './speakerAdvice.js';
import { registerBusinessMemory } from './businessMemory.js';
import { registerActionEvidence } from './actionEvidence.js';
import type { FastifyInstance } from 'fastify';
import { authenticate } from '../../../middleware/auth.js';
import { currentWorkspaceId } from '../../../kernel/workspace/index.js';
import {
  listUnresolvedMentions,
  resolveUnresolvedMention,
  bindUnresolvedMention,
  createPersonFromMention,
  ignoreUnresolvedMention,
  rejectMentionCandidate,
} from '../review/unresolvedReviewService.js';
import {
  scanPeopleDuplicates,
  listPeopleMergeCandidates,
  approvePeopleMergeCandidate,
  rejectPeopleMergeCandidate,
  undoPeopleMerge,
  listMergeLog,
} from '../review/peopleMergeService.js';
import {
  listRelationsForReview,
  confirmRelation,
  rejectRelation,
} from '../review/relationReviewService.js';
import { UUID_RE, reviewError, type MeetingNotesRouteCtx } from './context.js';

export function registerReviewRoutes(fastify: FastifyInstance, { engine }: MeetingNotesRouteCtx): void {
  registerSpeakerAdvice(fastify, { engine });
  registerActionEvidence(fastify, engine.deps);
  registerBusinessMemory(fastify, engine.deps);
  // ===== P4b 复核：未解析人名 =====
  fastify.get('/unresolved-mentions', { preHandler: authenticate }, async (request) => {
    const q = request.query as { status?: string; limit?: string };
    const items = await listUnresolvedMentions(engine.deps.db, {
      workspaceId: currentWorkspaceId(request),
      status: q.status,
      limit: q.limit ? parseInt(q.limit, 10) : undefined,
    });
    return { items };
  });

  fastify.post('/unresolved-mentions/:id/resolve', { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const ok = await resolveUnresolvedMention(engine.deps.db, id, currentWorkspaceId(request));
    if (!ok) { reply.status(404); return { error: 'Not Found' }; }
    return { ok: true };
  });

  // ===== ADR-005 G2.4 复核：待确认关系（Stage 2 低于门槛的 L2 边）=====
  fastify.get('/relations/review', { preHandler: authenticate }, async (request, reply) => {
    const q = request.query as { status?: string; rel?: string; meetingId?: string; limit?: string };
    if (q.meetingId !== undefined && (typeof q.meetingId !== 'string' || !UUID_RE.test(q.meetingId))) {
      return reply.code(400).send({ code: 'INVALID_MEETING_ID', message: '会议标识无效，请从会议详情重新进入复核。' });
    }
    const items = await listRelationsForReview(engine.deps.db, {
      workspaceId: currentWorkspaceId(request),
      status: q.status,
      rel: q.rel || undefined,
      meetingId: q.meetingId,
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
    if (!UUID_RE.test(id) || !personId || !UUID_RE.test(personId)) {
      reply.status(400);
      return { error: 'Bad Request', code: 'INVALID_ID' };
    }
    try { return await bindUnresolvedMention(engine.deps.db, id, personId, { workspaceId: currentWorkspaceId(request) }); } catch (e) { return reviewError(reply, e); }
  });

  fastify.post('/unresolved-mentions/:id/create', { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { canonicalName } = (request.body ?? {}) as { canonicalName?: string };
    if (!UUID_RE.test(id)) { reply.status(400); return { error: 'Bad Request', code: 'INVALID_ID' }; }
    try { return await createPersonFromMention(engine.deps, id, canonicalName, currentWorkspaceId(request)); } catch (e) { return reviewError(reply, e); }
  });

  fastify.post('/unresolved-mentions/:id/ignore', { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { reason } = (request.body ?? {}) as { reason?: string };
    if (!UUID_RE.test(id)) { reply.status(400); return { error: 'Bad Request', code: 'INVALID_ID' }; }
    try { return await ignoreUnresolvedMention(engine.deps.db, id, reason, currentWorkspaceId(request)); } catch (e) { return reviewError(reply, e); }
  });

  fastify.post('/unresolved-mentions/:id/reject-candidate', { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { personId } = (request.body ?? {}) as { personId?: string };
    if (!UUID_RE.test(id) || !personId || !UUID_RE.test(personId)) {
      reply.status(400);
      return { error: 'Bad Request', code: 'INVALID_ID' };
    }
    const ok = await rejectMentionCandidate(engine.deps.db, id, personId, currentWorkspaceId(request));
    if (!ok) { reply.status(404); return { error: 'Not Found' }; }
    return { ok: true };
  });

  // ===== 036 人物去重候选 / 合并日志 =====
  fastify.post('/people-merge-candidates/scan', { preHandler: authenticate }, async (request) => {
    const { workspaceId } = (request.body ?? {}) as { workspaceId?: string };
    const pairs = await scanPeopleDuplicates(engine.deps.db, {
      workspaceId: workspaceId && UUID_RE.test(workspaceId) ? workspaceId : null,
    });
    return { total: pairs.length, auto: pairs.filter((p) => p.auto).length };
  });

  fastify.get('/people-merge-candidates', { preHandler: authenticate }, async (request) => {
    const q = request.query as { status?: string; limit?: string };
    return {
      items: await listPeopleMergeCandidates(engine.deps.db, {
        status: q.status,
        limit: q.limit ? parseInt(q.limit, 10) : undefined,
      }),
    };
  });

  fastify.post('/people-merge-candidates/:id/approve', { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { targetId } = (request.body ?? {}) as { targetId?: string };
    if (!UUID_RE.test(id) || (targetId && !UUID_RE.test(targetId))) {
      reply.status(400);
      return { error: 'Bad Request', code: 'INVALID_ID' };
    }
    try {
      return { ok: true, ...(await approvePeopleMergeCandidate(engine.deps.db, id, targetId)) };
    } catch (e) { return reviewError(reply, e); }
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
    try {
      return { ok: true, restoredRefs: await undoPeopleMerge(engine.deps.db, id) };
    } catch (e: any) {
      reply.status(e?.code === '02000' ? 404 : e?.code === '22023' ? 409 : 500);
      return { error: 'Undo failed', message: e?.message };
    }
  });
}
