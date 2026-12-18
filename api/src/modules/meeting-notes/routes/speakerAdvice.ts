import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireSessionWorkspace, type MeetingNotesRouteCtx } from './context.js';
import { buildViewMeta } from '../../../kernel/contracts/index.js';
import { authenticate } from '../../../middleware/auth.js';
import { adviseSpeaker, AdviceError } from '../review/speakerAdvice.js';

export function registerSpeakerAdvice(app: FastifyInstance, { engine }: MeetingNotesRouteCtx) {
  app.post('/meetings/:id/participants/advice', { preHandler: authenticate }, async (request, reply) => {
    const workspaceId = requireSessionWorkspace(request, reply);
    if (!workspaceId) return;
    const actor = request.auth?.user?.id;
    if (!actor || actor === 'api-key') return reply.code(403).send({ message: '需要登录' });
    const params = z.object({ id: z.string().uuid() }).safeParse(request.params);
    const body = z
      .object({
        participantId: z.string().uuid(),
        sourceVersion: z.string().regex(/^[a-f0-9]{64}$/),
        confirmed: z.literal(true),
      })
      .strict()
      .safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ message: '请核对标签和发送范围' });
    try {
      const result = await adviseSpeaker(engine.deps, {
        workspaceId,
        actor,
        meetingId: params.data.id,
        ...body.data,
      });
      return {
        ...result,
        meta: buildViewMeta([...result.items, ...result.leads].map(() => ({ source: 'unknown' }))),
      };
    } catch (error) {
      if (error instanceof AdviceError) return reply.code(error.status).send({ message: error.message });
      return reply.code(502).send({ message: '推荐暂不可用，可继续手动复核' });
    }
  });
}
