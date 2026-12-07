// api/src/modules/meeting-notes/routes/meetings.ts
// 会议域子路由骨架（ADR-006 P2.1，新会议端点落在此处，router.ts 只出不进）

import type { FastifyInstance } from 'fastify';
import type { MeetingNotesRouteCtx } from './context.js';

export function registerMeetingRoutes(_fastify: FastifyInstance, _ctx: MeetingNotesRouteCtx): void {
  // 新会议相关端点增量挂载于此（老端点在 router.ts 保持零破坏）
}
