// api/src/modules/meeting-notes/routes/context.ts
// 子路由共享上下文（ADR-006 P2.1）

import { currentWorkspaceId, NO_WORKSPACE_SENTINEL } from '../../../kernel/workspace/index.js';
import type { FastifyReply, FastifyRequest } from 'fastify';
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

/** 明细和版本必须绑定已选择的工作区，未分配工作区的会话也不能操作。 */
export function requireSessionWorkspace(request: FastifyRequest, reply: FastifyReply): string | null {
  const id = currentWorkspaceId(request);
  if (id && id !== NO_WORKSPACE_SENTINEL) return id;
  reply.code(403).send({ code: 'NO_WORKSPACE', message: '请先选择工作区' });
  return null;
}
