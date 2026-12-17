import { z } from 'zod';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { reviewWritesEnabled } from '../../../config/scopeReview.js';
import { reviewOptions } from './scopeReview.js';
import type { MeetingNotesRouteCtx } from './context.js';
import { ReviewError, uuid } from '../scope/decision.js';
import { recommendations } from '../scope/recommendations.js';
import { history, subjectDirectory } from '../scope/subjectHistory.js';
import { followUp } from '../scope/followUp.js';
import { preview } from '../scope/followImpact.js';
import { clarify, clarification } from '../scope/clarifications.js';

export function registerFollowRoutes(app: FastifyInstance, { engine }: MeetingNotesRouteCtx) {
  const tx = engine.deps.db.withWorkspace ?? withWorkspaceTx;
  const handle =
    (mode: 'directory' | 'recommendations' | 'impact' | 'clarify' | 'history' | 'follow') =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const ws = req.auth?.workspace?.id,
          actor = req.auth?.user?.id;
        if (!ws || !actor) throw new ReviewError(403, 'FORBIDDEN');

        const data = await tx(ws, async (db) => {
          if (mode !== 'clarify') await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
          if (mode === 'directory')
            return subjectDirectory(
              db,
              ws,
              z
                .object({
                  kind: z.enum(['person', 'organization', 'project']),
                  q: z.string().trim().max(100).default(''),
                  limit: z.coerce.number().int().min(1).max(100).default(25),
                  offset: z.coerce.number().int().min(0).max(2147483647).default(0),
                })
                .strict()
                .parse(req.query),
            );
          const id = uuid.parse((req.params as { id: string }).id);
          if (mode === 'clarify') {
            z.object({}).strict().parse(req.query);
            if (!reviewWritesEnabled()) throw new ReviewError(403, 'WRITES_DISABLED');
            return clarify(
              db,
              ws,
              actor,
              id,
              uuid.parse(req.headers['idempotency-key']),
              clarification.parse(req.body),
            );
          }
          if (mode === 'history') {
            const { kind, asOf } = z
              .object({
                kind: z.enum(['person', 'project', 'organization']),
                asOf: z.string().datetime({ offset: true }).optional(),
              })
              .strict()
              .parse(req.query);
            return history(db, ws, id, kind, asOf ?? new Date().toISOString());
          }
          if (mode === 'follow') {
            const { scopeId, commitmentId } = z
              .object({ scopeId: uuid.optional(), commitmentId: uuid.optional() })
              .strict()
              .parse(req.query);
            return {
              ...(await followUp(db, ws, id, scopeId ?? null, commitmentId)),
              writable: !commitmentId && reviewWritesEnabled(),
            };
          }
          z.object({}).strict().parse(req.query);
          return mode === 'recommendations' ? recommendations(db, ws, id) : preview(db, ws, id);
        });
        const degraded = data.references === null;
        return {
          data,
          meta: {
            source: 'staged',
            freshness: new Date().toISOString(),
            display_state: degraded
              ? 'degraded'
              : data.total === 0 || data.state === 'empty' || data.events?.length === 0
                ? 'empty'
                : 'ok',
            ...(degraded ? { missing: ['references'] } : {}),
          },
        };
      } catch (e) {
        const error =
          e instanceof ReviewError
            ? e
            : e instanceof z.ZodError
              ? new ReviewError(400, 'BAD_REQUEST')
              : new ReviewError(503, mode === 'impact' ? 'IMPACT_FAILED' : 'UNAVAILABLE');
        return reply.code(error.status).send({
          code: error.code,
          message: error.status === 409 ? '记录已变更，请重新读取' : '请求无效或资源不可用',
          requestId: req.id,
          ...(error.code === 'IMPACT_FAILED' ? { state: 'failed' } : {}),
        });
      }
    };
  app.get('/subjects', reviewOptions, handle('directory'));
  app.get('/meetings/:id/scope-recommendations', reviewOptions, handle('recommendations'));
  app.get('/subjects/:id/history', reviewOptions, handle('history'));
  app.get('/meetings/:id/scope-follow-up', reviewOptions, handle('follow'));
  app.get('/scope-decisions/:id/impact', reviewOptions, handle('impact'));
  app.post('/scope-decisions/:id/clarifications', reviewOptions, handle('clarify'));
}
