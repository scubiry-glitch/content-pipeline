// api/src/modules/meeting-notes/routes/axes.ts
// 三轴域子路由骨架（ADR-006 P2.1，新三轴端点落在此处，router.ts 只出不进）

import type { FastifyInstance } from 'fastify';
import type { MeetingNotesRouteCtx } from './context.js';

export function registerAxesRoutes(_fastify: FastifyInstance, _ctx: MeetingNotesRouteCtx): void {
  // 新三轴聚合与元信息端点增量挂载于此
}
