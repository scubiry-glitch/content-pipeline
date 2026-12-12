import type { FastifyReply, FastifyRequest } from 'fastify';
import { resolveWriteWorkspaceId } from '../../../kernel/workspace/index.js';
import type { DatabaseAdapter, ScopeRef } from '../types.js';
import { UUID_RE } from './context.js';

/** 入队预检与执行都使用同一工作区及规范化后的范围。旧链接允许用 slug 或 scope 指代分组。 */
export async function resolveRunScope(
  db: DatabaseAdapter, request: FastifyRequest, reply: FastifyReply,
  input: { kind?: string; id?: string },
): Promise<{ workspaceId: string; scope: ScopeRef } | null> {
  let workspaceId = resolveWriteWorkspaceId(request, reply);
  if (workspaceId === undefined) return null;
  const { kind, id } = input;

  // 后台单场补算脚本使用 API key，无会话工作区，与 runEngine 的资产兜底一致。
  if (!workspaceId && kind === 'meeting' && id) {
    const result = await db.query('SELECT workspace_id::text AS workspace_id FROM assets WHERE id = $1', [id]);
    workspaceId = result.rows[0]?.workspace_id;
  }
  if (!workspaceId) {
    reply.code(403).send({ code: 'NO_WORKSPACE', message: '请先选择工作区' });
    return null;
  }
  if (kind === 'library') return { workspaceId, scope: { kind } };
  if (kind === 'meeting') return { workspaceId, scope: { kind, id } };
  if (kind !== 'project' && kind !== 'topic' && kind !== 'client' && kind !== 'scope') {
    reply.code(400).send({ error: 'Bad Request', message: `invalid scope kind: ${kind ?? 'unknown'}` });
    return null;
  }
  if (!id || typeof id !== 'string') {
    reply.code(400).send({ error: 'Bad Request', code: 'SCOPE_ID_REQUIRED', message: `scope.id required for kind=${kind}` });
    return null;
  }
  // 常规 UUID 由 meetingsForVersion 联合工作区和类别校验，不额外查表。
  if (kind !== 'scope' && UUID_RE.test(id)) return { workspaceId, scope: { kind, id } };

  const { rows } = await db.query(
    `SELECT id, kind FROM mn_scopes
      WHERE workspace_id = $1 AND (id::text = $2 OR slug = $2)
        AND ($3::text IS NULL OR kind = $3)
      LIMIT 2`,
    [workspaceId, id, kind === 'scope' ? null : kind],
  );
  // slug 只在相同类别内唯一，旧 scope 请求命中多个类别时不能猜。
  if (rows.length !== 1) {
    reply.code(400).send({ error: 'Bad Request', message: `unknown or ambiguous scope: ${id}` });
    return null;
  }
  return { workspaceId, scope: { kind: rows[0].kind, id: rows[0].id } };
}
