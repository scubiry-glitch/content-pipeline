// api/src/kernel/workspace/withWorkspace.ts
// Workspace 范围限定与 RLS 事务包装工具（ADR-006 P1.1 迁入 kernel/workspace）

import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { query, getClient } from '../../db/connection.js';

/**
 * 永远不会匹配任何真实 workspace 的 UUID。用于 session 用户没加入任何 ws 时，
 * 防止因为 currentWorkspaceId() === null 而绕过过滤看到全库数据。
 */
export const NO_WORKSPACE_SENTINEL = '00000000-0000-0000-0000-000000000000';

/**
 * 从已认证请求里取当前 workspace id：
 *   - api-key 凭证 (admin 全局视图)           → null
 *   - session 用户已选 workspace              → 实际 UUID
 *   - session 用户未加入/未选 workspace       → NO_WORKSPACE_SENTINEL
 */
export function currentWorkspaceId(request: FastifyRequest): string | null {
  const auth = request.auth;
  if (!auth) return null;
  if (auth.via === 'api-key') return null;
  return auth.workspace?.id ?? NO_WORKSPACE_SENTINEL;
}

/** 在 authenticate 后执行。预期工作区仅用于识别旧标签页，不能用来指定实际查询范围。 */
export async function checkExpectedWorkspace(request: FastifyRequest, reply: FastifyReply) {
  const { expectedWorkspaceId } = request.query as { expectedWorkspaceId?: string };
  if (expectedWorkspaceId !== undefined && expectedWorkspaceId !== currentWorkspaceId(request)) {
    return reply.code(409).send({ message: '工作区已切换，请刷新页面后重试' });
  }
}

/** 强制取 workspace id；没有就 reply 403 并返回 null。 */
export function requireWorkspaceId(
  request: FastifyRequest,
  reply: FastifyReply,
): string | null {
  const wsId = currentWorkspaceId(request);
  if (!wsId) {
    reply.status(403).send({
      error: 'Forbidden',
      message: 'No workspace selected; switch to a workspace before performing this action',
      code: 'NO_WORKSPACE',
    });
    return null;
  }
  return wsId;
}

/** 写路径解析 workspaceId，拦截无 workspace 的 session 用户返回 403 NO_WORKSPACE。 */
export function resolveWriteWorkspaceId(
  request: FastifyRequest,
  reply: FastifyReply,
): string | null | undefined {
  const auth = request.auth;
  if (!auth) {
    reply.status(401).send({
      error: 'Unauthorized',
      message: 'Authentication required',
      code: 'NO_AUTH',
    });
    return undefined;
  }
  if (auth.via === 'api-key') return null;
  const wsId = auth.workspace?.id;
  if (!wsId) {
    reply.status(403).send({
      error: 'Forbidden',
      message: '当前账号未加入任何 workspace, 请联系管理员邀请你加入工作区后再操作',
      code: 'NO_WORKSPACE',
    });
    return undefined;
  }
  return wsId;
}

/**
 * 校验某行实体属于当前 workspace。
 * mode='read' 允许 is_shared=true；mode='write' 严格匹配当前 workspace。
 */
export async function assertRowInWorkspace(
  table: string,
  idColumn: string,
  rowId: string,
  workspaceId: string,
  mode: 'read' | 'write' = 'write',
): Promise<boolean> {
  if (!/^[a-z_][a-z0-9_]*$/i.test(table) || !/^[a-z_][a-z0-9_]*$/i.test(idColumn)) {
    throw new Error(`assertRowInWorkspace: invalid identifier ${table}.${idColumn}`);
  }
  const wsClause =
    mode === 'read'
      ? `(workspace_id = $2 OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))`
      : `workspace_id = $2`;
  const sql = `SELECT 1 FROM "${table}" WHERE "${idColumn}" = $1 AND ${wsClause} LIMIT 1`;
  const r = await query(sql, [rowId, workspaceId]);
  return r.rows.length > 0;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * RLS 兜底事务包装：BEGIN → SET LOCAL app.workspace_id → fn → COMMIT / ROLLBACK。
 */
export async function withWorkspaceTx<T>(
  workspaceId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  if (!UUID_RE.test(workspaceId)) {
    throw new Error('withWorkspaceTx: workspaceId must be a UUID');
  }
  const client = await getClient();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL app.workspace_id = '${workspaceId}'`);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
