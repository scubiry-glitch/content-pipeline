import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { knowledgeRequest } from './knowledge.js';
import { generateInfographic } from '../infographics/generate.js';
import { configuredInfographicRenderer, type InfographicRenderer } from '../infographics/renderer.js';
import { isInfographicLocalOnly } from '../../../config/dispatchConfig.js';
import {
  configuredRemoteInfographicWorker,
  readRemoteInfographicJob,
} from '../infographics/remoteQueue.js';

const kind = z.enum(['document', 'discussion', 'meeting_question', 'meeting_signal']);
const body = z
  .object({
    members: z
      .array(z.object({ kind, id: z.string().min(1).max(200) }).strict())
      .min(1)
      .max(20),
    confirmation: z
      .object({ auditId: z.string().uuid(), reason: z.string().trim().min(1).max(250) })
      .strict()
      .optional(),
  })
  .strict();
export function registerInfographic(app: FastifyInstance, renderer?: InfographicRenderer) {
  app.post('/storylines/:id/infographic', (req, reply) =>
    knowledgeRequest(req, reply, async (ws) => {
      reply.header('Cache-Control', 'private, no-store');
      const q = z
        .object({
          workspaceId: z.string().uuid(),
          scopeId: z.string().uuid().optional(),
          source: kind.optional(),
        })
        .strict()
        .parse(req.query);
      const lineKey = z.object({ id: z.string().min(1).max(200) }).parse(req.params).id;
      const input = body.parse(req.body);
      const localRenderer = renderer ?? configuredInfographicRenderer();
      const remoteWorker =
        renderer || isInfographicLocalOnly()
          ? undefined
          : configuredRemoteInfographicWorker();
      const reqInput = {
        ws,
        lineKey,
        scopeId: q.scopeId?.toLowerCase() ?? null,
        source: q.source,
        ...input,
        actor: req.auth!.user.id,
        sessionActor: req.auth!.via === 'session',
      };
      let result = await generateInfographic(
        reqInput,
        remoteWorker ? undefined : localRenderer,
        remoteWorker,
      );
      if (!renderer && result?.status === 'unconfigured' && remoteWorker && localRenderer) {
        result = await generateInfographic(reqInput, localRenderer, undefined);
      }
      if (result?.status === 'blocked') reply.code(403);
      if (result?.status === 'changed') reply.code(409);
      return result;
    }),
  );

  app.get('/storylines/:id/infographic/jobs/:jobId', (req, reply) =>
    knowledgeRequest(req, reply, async (ws) => {
      reply.header('Cache-Control', 'private, no-store');
      z.object({
        workspaceId: z.string().uuid(),
        scopeId: z.string().uuid().optional(),
        source: kind.optional(),
      })
        .strict()
        .parse(req.query);
      const params = z
        .object({
          id: z.string().min(1).max(200),
          jobId: z.string().uuid(),
        })
        .parse(req.params);
      return readRemoteInfographicJob({
        workspaceId: ws,
        lineKey: params.id,
        jobId: params.jobId,
        actorId: req.auth!.user.id,
      });
    }),
  );
}
