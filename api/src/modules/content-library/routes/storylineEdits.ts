import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { editStoryline } from '../storylines/detailActions.js';
import { inKnowledgeWorkspace } from './knowledge.js';
function target(req: FastifyRequest) {
  const { scopeId } = z
    .object({ workspaceId: z.string().uuid(), scopeId: z.string().uuid().optional() })
    .strict()
    .parse(req.query);
  const { id } = z.object({ id: z.string().min(1).max(200) }).parse(req.params);
  return { scope: scopeId?.toLowerCase() ?? null, key: id };
}
export function registerStorylineEdits(app: FastifyInstance) {
  app.patch('/storylines/:id/goal', (req, reply) =>
    inKnowledgeWorkspace(req, reply, (db, ws) => {
      const { scope, key } = target(req);
      const input = z
        .object({ text: z.string().trim().min(1).max(2000), revision: z.number().int().nonnegative() })
        .strict()
        .parse(req.body);
      return editStoryline(db, ws, scope, key, { ...input, actor: req.auth!.user.id });
    }),
  );
  app.patch('/storylines/:id/members', (req, reply) =>
    inKnowledgeWorkspace(req, reply, (db, ws) => {
      const { scope, key } = target(req);
      const input = z
        .object({
          kind: z.enum(['document', 'discussion', 'meeting_question', 'meeting_signal']),
          id: z.string().min(1).max(500),
          included: z.boolean(),
        })
        .strict()
        .parse(req.body);
      return editStoryline(db, ws, scope, key, input);
    }),
  );
}
