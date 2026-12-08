import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { knowledgeRequest } from './knowledge.js';
import { runScopeTopicCandidates } from '../topics/candidates.js';
import { reviewTopics, decideQuestions } from '../topics/review.js';
import type { LLMAdapter } from '../types.js';
const uuid = z
  .string()
  .uuid()
  .transform((s) => s.toLowerCase());
const query = z.object({ workspaceId: uuid.optional(), scopeId: uuid }).strict();
export function registerTopicCandidates(app: FastifyInstance, provider?: LLMAdapter) {
  app.get('/topic-candidates', (req, rep) =>
    knowledgeRequest(req, rep, (ws) => {
      const q = query.partial().parse(req.query);
      return withWorkspaceTx(ws, (db) => reviewTopics(db, ws, q.scopeId ?? null));
    }),
  );
  app.post('/topic-candidates/run', (req, rep) =>
    knowledgeRequest(req, rep, (ws) => runScopeTopicCandidates(ws, query.parse(req.query).scopeId, provider)),
  );
  app.patch('/topic-candidates/:id', (req, rep) =>
    knowledgeRequest(req, rep, (ws) => {
      const q = query.parse(req.query),
        { id } = z.object({ id: uuid }).parse(req.params);
      const b = z
        .object({ questionIds: z.array(uuid).min(1).max(1000), state: z.enum(['confirmed', 'rejected']) })
        .strict()
        .parse(req.body);
      return withWorkspaceTx(ws, (db) =>
        decideQuestions(db, ws, q.scopeId, id, b.questionIds, b.state, req.auth!.user.id),
      );
    }),
  );
}
