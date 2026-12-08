import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  registrySubjectDomainReady,
  renameSubject,
  setRegistrySubjectDomain,
} from '../../../kernel/registry/index.js';
import { moveGraphLine } from '../storylines/aggregationRepository.js';
import { inKnowledgeWorkspace } from './knowledge.js';

const entry = z.object({ id: z.string().uuid() });
export function registerGraphActions(app: FastifyInstance) {
  const selection = z.object({ workspaceId: z.string().uuid() });
  app.patch('/subjects/:id/name', (req, reply) =>
    inKnowledgeWorkspace(req, reply, (db, ws) => {
      selection.strict().parse(req.query);
      const id = entry.parse(req.params).id;
      const { name } = z
        .object({ name: z.string().trim().min(1).max(250) })
        .strict()
        .parse(req.body);
      return renameSubject(db, ws, id, name);
    }),
  );
  app.patch('/subjects/:id/domain', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      selection.strict().parse(req.query);
      const id = entry.parse(req.params).id;
      const { domainId } = z.object({ domainId: z.string().uuid() }).strict().parse(req.body);
      if (!(await registrySubjectDomainReady(db)))
        throw Object.assign(new Error('当前库尚未启用主体领域调整'), { statusCode: 409 });
      return setRegistrySubjectDomain(db, ws, id, domainId);
    }),
  );
  app.patch('/storylines/:id/subject', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      const { scopeId } = selection.extend({ scopeId: z.string().uuid().optional() }).strict().parse(req.query);
      const key = z.object({ id: z.string().min(1).max(200) }).parse(req.params).id;
      const { subjectId } = z.object({ subjectId: z.string().uuid() }).strict().parse(req.body);
      return moveGraphLine(db, ws, scopeId?.toLowerCase() ?? null, key, subjectId);
    }),
  );
}
