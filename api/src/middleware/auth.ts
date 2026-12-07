// 认证中间件
// 支持两种凭证（共存）：
//   1) Cookie session（cp_session）—— 真实用户登录后写入；
//   2) X-API-Key —— MVP 兼容凭证（兼容期保留，第 3 期移除）。
// 解析成功后注入 request.auth = { user, workspace, workspaces, sessionId, via }。

import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import {
  resolveSession,
  SESSION_COOKIE_NAME,
  type ResolvedSession,
} from '../services/auth/sessions.js';

export interface RequestAuth {
  user: ResolvedSession['user'] | { id: 'api-key'; email: 'api-key@local'; name: 'API Key'; isSuperAdmin: true; mustChangePassword: false };
  workspace: ResolvedSession['currentWorkspace'];
  workspaces: ResolvedSession['workspaces'];
  sessionId: string | null;
  via: 'session' | 'api-key';
  /** session 路径才有; api-key 凭证为 null */
  expiresAt: Date | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: RequestAuth;
  }
}

function getAPIKey(): string {
  return process.env.ADMIN_API_KEY || 'dev-api-key-change-in-production';
}

function isApiKeyDisabled(): boolean {
  return process.env.AUTH_DISABLE_API_KEY === 'true';
}

export function setupAuth(_fastify: FastifyInstance) {
  // 注册由 server.ts 完成（@fastify/cookie + 路由）
}

function extractBearerToken(request: FastifyRequest): string | null {
  const raw = request.headers.authorization;
  if (typeof raw !== 'string') return null;
  const m = raw.match(/^Bearer\s+(.+)$/i);
  const token = m?.[1]?.trim();
  return token && token.length > 0 ? token : null;
}

async function tryResolveAuth(request: FastifyRequest): Promise<RequestAuth | null> {
  // 1) Cookie session 或 Authorization: Bearer <session-token>（支持前端跨域私有部署）
  const bearerToken = extractBearerToken(request);
  const sessionToken = request.cookies?.[SESSION_COOKIE_NAME] || bearerToken;
  if (sessionToken) {
    const session = await resolveSession(sessionToken).catch(() => null);
    if (session) {
      return {
        user: session.user,
        workspace: session.currentWorkspace,
        workspaces: session.workspaces,
        sessionId: session.sessionId,
        via: 'session',
        expiresAt: session.expiresAt,
      };
    }
  }

  // 2) X-API-Key 或 Authorization: Bearer <api-key>
  if (!isApiKeyDisabled()) {
    const apiKey = request.headers['x-api-key'] || bearerToken;
    if (apiKey && apiKey === getAPIKey()) {
      return {
        user: {
          id: 'api-key',
          email: 'api-key@local',
          name: 'API Key',
          isSuperAdmin: true,
          mustChangePassword: false,
        },
        workspace: null,
        workspaces: [],
        sessionId: null,
        via: 'api-key',
        expiresAt: null,
      };
    }
  }

  return null;
}

function unauthorized(reply: FastifyReply, message = 'Authentication required') {
  // 必须 reply.send() 才会真的中断后续 handler; 单独 return 在某些场景仍会让
  // handler 跑下去, 然后因 request.auth=undefined 抛 "Cannot read properties of undefined".
  return reply.code(401).send({
    error: 'Unauthorized',
    message,
    code: 'UNAUTHORIZED',
  });
}

/** 强制认证：未通过则 401。 */
export async function authenticate(request: FastifyRequest, reply: FastifyReply) {
  const auth = await tryResolveAuth(request);
  if (!auth) {
    return unauthorized(reply);
  }
  request.auth = auth;
  // 兼容旧代码：(request as any).user?.id
  (request as any).user = { id: auth.user.id, role: auth.user.isSuperAdmin ? 'super_admin' : 'user' };
}

/** 可选认证：未通过也继续执行；通过则注入 request.auth。 */
export async function optionalAuth(request: FastifyRequest, _reply: FastifyReply) {
  const auth = await tryResolveAuth(request);
  if (auth) {
    request.auth = auth;
    (request as any).user = { id: auth.user.id, role: auth.user.isSuperAdmin ? 'super_admin' : 'user' };
  }
}

/** 要求 super_admin。 */
export async function requireSuperAdmin(request: FastifyRequest, reply: FastifyReply) {
  await authenticate(request, reply);
  if (reply.sent) return;
  if (!request.auth?.user.isSuperAdmin) {
    reply.status(403);
    return {
      error: 'Forbidden',
      message: 'super_admin required',
      code: 'FORBIDDEN',
    };
  }
}

/** 要求当前 session 选中了一个 workspace。 */
export async function requireWorkspace(request: FastifyRequest, reply: FastifyReply) {
  await authenticate(request, reply);
  if (reply.sent) return;
  if (!request.auth?.workspace) {
    reply.status(403);
    return {
      error: 'Forbidden',
      message: 'No workspace selected',
      code: 'NO_WORKSPACE',
    };
  }
}
