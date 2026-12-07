// api/src/modules/meeting-notes/routes/topicBriefs.ts
// 议题优先横向视图子路由骨架（ADR-006 P2.1 → P2.2 实现）

import type { FastifyInstance } from 'fastify';
import type { MeetingNotesRouteCtx } from './context.js';

export function registerTopicBriefsRoutes(_fastify: FastifyInstance, _ctx: MeetingNotesRouteCtx): void {
  // P2.2 将在此挂载 /meetings/:id/topics 与 /scopes/:id/topics
}
