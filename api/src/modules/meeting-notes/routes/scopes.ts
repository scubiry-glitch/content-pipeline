// api/src/modules/meeting-notes/routes/scopes.ts
// Scope 域子路由骨架（ADR-006 P2.1，新 Scope 端点落在此处，router.ts 只出不进）

import type { FastifyInstance } from 'fastify';
import type { MeetingNotesRouteCtx } from './context.js';

export function registerScopesRoutes(_fastify: FastifyInstance, _ctx: MeetingNotesRouteCtx): void {
  // 新 Scope 相关端点增量挂载于此
}
