import { decideMeetingMerge, meetingNotFoundBody, queryMeetingMerge } from '../dedupe/meetingMerge.js';
// api/src/modules/meeting-notes/routes/topicBriefs.ts
// 议题优先横向视图子路由（ADR-006 P2.2，纯 L1/L2 + v_*，零 LLM）

import type { FastifyInstance } from 'fastify';
import { authenticate } from '../../../middleware/auth.js';
import { currentWorkspaceId } from '../../../kernel/workspace/index.js';
import { getMeetingTopicBriefs, getScopeTopicBriefs } from '../l3/topicBriefService.js';
import type { MeetingNotesRouteCtx } from './context.js';

export function registerTopicBriefsRoutes(fastify: FastifyInstance, { engine }: MeetingNotesRouteCtx): void {
  fastify.get<{ Params: { id: string } }>(
    '/meetings/:id/topics',
    { preHandler: authenticate },
    async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const res = await getMeetingTopicBriefs(engine.deps.db, wsId, request.params.id, request.auth?.via === 'api-key' ? 'admin' : 'workspace');
      if (!res && wsId) {
        const merge = decideMeetingMerge(await queryMeetingMerge(engine.deps.db, request.params.id, wsId));
        if (merge.status === 'merged_redirect') return reply.code(404).send(meetingNotFoundBody(merge));
      }
      if (!res) {
        return reply.code(404).send({ error: 'Not Found', code: 'MEETING_NOT_FOUND' });
      }
      return res;
    },
  );

  fastify.get<{ Params: { id: string } }>(
    '/scopes/:id/topics',
    { preHandler: authenticate },
    async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const res = await getScopeTopicBriefs(engine.deps.db, wsId, request.params.id);
      if (!res) {
        return reply.code(404).send({ error: 'Not Found', code: 'SCOPE_NOT_FOUND' });
      }
      return res;
    },
  );
}
