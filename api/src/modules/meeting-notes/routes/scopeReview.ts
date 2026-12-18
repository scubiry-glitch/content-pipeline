import { reviewWritesEnabled } from '../../../config/scopeReview.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../../../middleware/auth.js';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { filters, inbox, reviewOf } from '../scope/review.js';
import { snapshots, sourceTitles } from '../scope/reviewRead.js';
import { decisionSchema, decideScope, ReviewError, uuid } from '../scope/decision.js';
import { SuggestionError } from '../scope/suggestRepository.js';
import type { MeetingNotesRouteCtx } from './context.js';

const query = z
  .object({
    filter: z.enum(filters).default('needs_review'),
    q: z.string().trim().max(200).default(''),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    offset: z.coerce.number().int().nonnegative().safe().default(0),
  })
  .strict();

export const reviewOptions = {
  preHandler: authenticate,
  async onSend(req: FastifyRequest, reply: FastifyReply, payload: unknown) {
    reply.header('Cache-Control', 'no-store');
    if (reply.statusCode === 401)
      return JSON.stringify({ code: 'UNAUTHORIZED', message: '请登录', requestId: req.id });
    return payload;
  },
};

export function registerReviewRoutes(fastify: FastifyInstance, { engine }: MeetingNotesRouteCtx) {
  const tx = engine.deps.db.withWorkspace ?? withWorkspaceTx;
  const handle = (mode: 'inbox' | 'review' | 'decision') => async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      const ws = req.auth?.workspace?.id,
        actor = req.auth?.user?.id;
      if (!ws || !actor) throw new ReviewError(403, 'FORBIDDEN');
      const params = mode === 'inbox' ? query.parse(req.query) : undefined;
      const id = params ? undefined : uuid.parse((req.params as { id: string }).id);
      const data = await tx(ws, async (db) => {
        if (mode === 'decision') {
          if (!reviewWritesEnabled()) throw new ReviewError(403, 'WRITES_DISABLED');
          return decideScope(
            db,
            engine.deps,
            ws,
            actor,
            id!,
            uuid.parse(req.headers['idempotency-key']),
            decisionSchema.parse(req.body),
          );
        }
        const rows = await snapshots(db, ws, id, params?.q);
        if (params) return inbox(rows, params);
        if (!rows.length) throw new ReviewError(404, 'NOT_FOUND');
        const review = reviewOf(rows[0]);
        if (!reviewWritesEnabled()) review.allowedActions = [];
        const titles = await sourceTitles(db, ws, id!, review.evidence.map(e => e.meetingId));
        return { ...review, sourceTitles: titles };
      });
      const degraded =
        mode === 'review' && data.suggestions.some((s: { evidenceIds: string[] }) => !s.evidenceIds.length);
      return {
        data,
        meta: {
          source: 'staged',
          freshness: new Date().toISOString(),
          display_state: degraded ? 'degraded' : data.total === 0 ? 'empty' : 'ok',
          ...(degraded ? { missing: ['evidence'] } : {}),
        },
      };
    } catch (e) {
      const error =
        e instanceof ReviewError
          ? e
          : e instanceof z.ZodError
            ? new ReviewError(400, 'BAD_REQUEST')
            : e instanceof SuggestionError
              ? new ReviewError(e.code === 'NOT_FOUND' ? 404 : e.code === 'INVALID_TARGET' ? 422 : 409, e.code)
              : new ReviewError(503, 'UNAVAILABLE');
      return reply.code(error.status).send({
        code: error.code,
        message:
          error.status === 409
            ? '状态已变化，请重新核对'
            : error.status === 503
              ? '审核暂时不可用'
              : '请求无效或资源不可用',
        requestId: req.id,
      });
    }
  };
  const options = reviewOptions;
  fastify.get('/scope-inbox', options, handle('inbox'));
  fastify.get('/meetings/:id/scope-review', options, handle('review'));
  fastify.post('/meetings/:id/scope-decisions', options, handle('decision'));
}
