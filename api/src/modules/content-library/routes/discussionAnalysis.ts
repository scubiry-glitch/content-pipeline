import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { knowledgeRequest } from './knowledge.js';
import { analyzeWorkspaceDiscussion } from '../discussions/repository.js';
import type { LLMAdapter } from '../types.js';

export function registerDiscussionAnalysis(app: FastifyInstance, provider?: LLMAdapter) {
  const path = '/discussions/:id/evidence-analysis';
  function handle(req: FastifyRequest, reply: FastifyReply) {
    return knowledgeRequest(req, reply, async (ws) => {
      const { id } = z.object({ id: z.string().trim().min(1).max(200) }).parse(req.params);
      const q = z
        .object({ workspaceId: z.string().uuid().optional(), scopeId: z.string().uuid().optional() })
        .strict()
        .parse(req.query);
      return analyzeWorkspaceDiscussion(
        { workspaceId: ws, scopeId: q.scopeId?.toLowerCase() ?? null, id },
        req.method === 'POST' ? 'generate' : 'read',
        provider,
      );
    });
  }
  app.get(path, handle);
  app.post(path, handle);
}
