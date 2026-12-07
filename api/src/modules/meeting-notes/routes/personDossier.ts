// api/src/modules/meeting-notes/routes/personDossier.ts
// 人物单页（Person Dossier）子路由骨架（ADR-006 P2.1 → P2.4 实现）

import type { FastifyInstance } from 'fastify';
import type { MeetingNotesRouteCtx } from './context.js';

export function registerPersonDossierRoutes(_fastify: FastifyInstance, _ctx: MeetingNotesRouteCtx): void {
  // P2.4 将在此挂载 /people/:id/dossier
}
