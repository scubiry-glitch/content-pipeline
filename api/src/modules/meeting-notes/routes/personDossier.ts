// api/src/modules/meeting-notes/routes/personDossier.ts
// 人物单页（Person Dossier）子路由（ADR-006 P2.4，零 LLM）

import type { FastifyInstance } from 'fastify';
import { authenticate } from '../../../middleware/auth.js';
import { currentWorkspaceId } from '../../../kernel/workspace/index.js';
import { getPersonDossier } from '../l3/personDossierService.js';
import type { MeetingNotesRouteCtx } from './context.js';

export function registerPersonDossierRoutes(fastify: FastifyInstance, { engine }: MeetingNotesRouteCtx): void {
  fastify.get<{ Params: { id: string } }>(
    '/people/:id/dossier',
    { preHandler: authenticate },
    async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const q = (request.query as Record<string, string | undefined>) ?? {};
      const dossier = await getPersonDossier(engine.deps.db, wsId, request.params.id, {
        scopeId: q.scopeId ?? null,
        meetingId: q.meetingId ?? null,
        days: q.days ? Number(q.days) : null,
      });
      if (!dossier) {
        return reply.code(404).send({ error: 'Not Found', code: 'PERSON_NOT_FOUND' });
      }
      return dossier;
    },
  );
}
