// api/src/kernel/workspace/workspaceGuard.ts
// 通用路由层 workspace 守卫工厂（ADR-006 P1.1，替代各模块自建 workspaceGuard）
//
// 两条线：
//   1) URL :id 行级守卫 — 按 URL 倒数第二段 (collection) 映射到表，校验行归属当前 ws（跨 ws 一律 404）
//   2) scopeId 链式验证 — 校验 query/body 中的 scopeId/scopes/scopeIds 属于当前 ws（或 is_shared ws）

import type { FastifyReply, FastifyRequest } from 'fastify';
import { assertRowInWorkspace, currentWorkspaceId } from './withWorkspace.js';
import { query } from '../../db/connection.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function collectScopeIds(value: unknown, out: string[]): void {
  if (value == null) return;
  if (typeof value === 'string') {
    if (value.includes(',')) {
      for (const part of value.split(',')) collectScopeIds(part.trim(), out);
      return;
    }
    if (UUID_RE.test(value)) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const x of value) collectScopeIds(x, out);
  }
}

export interface WorkspaceGuardConfig {
  /** URL collection 段 → 表名映射（用于 :id 行级守卫） */
  collectionTable: Readonly<Record<string, string>>;
  /** 是否校验 query/body 中的 scopeId / scopes / scopeIds 归属（默认 true） */
  checkScopeIds?: boolean;
  /** scope 归属查询表，默认 mn_scopes */
  scopeTable?: string;
}

/**
 * 创建 Fastify preHandler 风格的 workspace 守卫。
 * api-key 路径 (admin 全局视图) wsId === null，跳过检查。
 */
export function createWorkspaceGuard(config: WorkspaceGuardConfig) {
  const scopeTable = config.scopeTable ?? 'mn_scopes';
  if (!/^[a-z_][a-z0-9_]*$/i.test(scopeTable)) {
    throw new Error(`createWorkspaceGuard: invalid scopeTable ${scopeTable}`);
  }
  const checkScopes = config.checkScopeIds !== false;

  return async function workspaceGuard(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const wsId = currentWorkspaceId(request);
    if (wsId === null) return;

    // 1) URL :id 行级守卫
    const params = (request.params as Record<string, string> | undefined) ?? {};
    const fullUrl = (request.url || '').split('?')[0];
    const seg = fullUrl.split('/').filter(Boolean);

    for (const id of Object.values(params)) {
      if (typeof id !== 'string' || !id) continue;
      const idxId = seg.indexOf(id);
      if (idxId <= 0) continue;
      const collection = seg[idxId - 1];
      const table = config.collectionTable[collection];
      if (!table) continue;
      const mode = request.method === 'GET' ? 'read' : 'write';
      try {
        const ok = await assertRowInWorkspace(table, 'id', id, wsId, mode);
        if (!ok) {
          reply.code(404).send({ error: 'Not Found' });
          return;
        }
      } catch {
        reply.code(404).send({ error: 'Not Found' });
        return;
      }
    }

    if (!checkScopes) return;

    // 2) scopeId / scopes / scopeIds 链式验证
    const queryObj = (request.query as Record<string, unknown> | undefined) ?? {};
    const bodyObj = (request.body as Record<string, unknown> | undefined) ?? {};
    const scopeIds: string[] = [];
    collectScopeIds(queryObj.scopeId, scopeIds);
    collectScopeIds(queryObj.scopes, scopeIds);
    collectScopeIds(bodyObj.scopeId, scopeIds);
    collectScopeIds(bodyObj.scopeIds, scopeIds);
    if (scopeIds.length === 0) return;

    const uniq = Array.from(new Set(scopeIds));
    let allowed: Set<string>;
    try {
      const r = await query(
        `SELECT id::text AS id FROM "${scopeTable}"
          WHERE id = ANY($1::uuid[])
            AND (workspace_id = $2 OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))`,
        [uniq, wsId],
      );
      allowed = new Set((r.rows as Array<{ id: string }>).map((row) => row.id));
    } catch {
      reply.code(404).send({ error: 'Not Found' });
      return;
    }
    for (const sid of uniq) {
      if (!allowed.has(sid)) {
        reply.code(404).send({ error: 'Not Found' });
        return;
      }
    }
  };
}
