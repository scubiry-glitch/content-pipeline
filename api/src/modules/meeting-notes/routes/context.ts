// api/src/modules/meeting-notes/routes/context.ts
// 子路由共享上下文（ADR-006 P2.1）

import type { FastifyReply } from 'fastify';
import type { MeetingNotesEngine } from '../MeetingNotesEngine.js';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MeetingNotesRouteCtx {
  engine: MeetingNotesEngine;
}

export function reviewError(reply: FastifyReply, e: any) {
  const map: Record<string, number> = {
    NOT_FOUND: 404,
    PERSON_NOT_FOUND: 404,
    WS_MISMATCH: 422,
    NO_WORKSPACE: 422,
    BAD_NAME: 422,
    BAD_TARGET: 400,
    NOT_PENDING: 409,
    SAME_ID: 400,
  };
  const status = map[e?.code] ?? 500;
  reply.status(status);
  return {
    error: status === 500 ? 'Internal Server Error' : 'Bad Request',
    code: e?.code,
    message: e?.message ?? String(e),
  };
}
