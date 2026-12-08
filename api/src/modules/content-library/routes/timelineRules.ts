import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { changeRule, ruleInput } from '../timeline/rules.js';
import { inKnowledgeWorkspace } from './knowledge.js';

const params = z.object({ id: z.string().uuid() });
const workspace = z.object({ workspaceId: z.string().uuid() }).strict();
const version = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER - 1);
export function registerTimelineRules(app: FastifyInstance) {
  app.put('/timeline/rules/:id', (req, reply) =>
    inKnowledgeWorkspace(req, reply, (db, ws) => {
      workspace.parse(req.query);
      const { id } = params.parse(req.params);
      const { revision, ...fields } = z.object({ revision: version }).passthrough().parse(req.body);
      return changeRule(db, ws, id, revision, ruleInput.parse(fields));
    }),
  );
  app.delete('/timeline/rules/:id', (req, reply) =>
    inKnowledgeWorkspace(req, reply, (db, ws) => {
      const { revision } = workspace
        .extend({
          revision: z.coerce
            .number()
            .int()
            .positive()
            .max(Number.MAX_SAFE_INTEGER - 1),
        })
        .parse(req.query);
      return changeRule(db, ws, params.parse(req.params).id, revision, null);
    }),
  );
}
