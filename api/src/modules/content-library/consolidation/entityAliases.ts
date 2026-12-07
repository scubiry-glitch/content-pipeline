// api/src/modules/content-library/consolidation/entityAliases.ts
// 公共主体的租户私有别名读写接口（ADR-006 P1.2）
// 所有写路径只落 content_entity_aliases(workspace_id, entity_id, alias)，绝不写回 content_entities.aliases；
// 所有读路径强制显式按 workspace_id 过滤。

import type { DatabaseAdapter } from '../types.js';

function normalizeAliases(aliases: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const a of aliases ?? []) {
    const trimmed = String(a ?? '').trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** 为指定租户添加公共主体的私有别名（不修改 content_entities） */
export async function addPrivateEntityAliases(
  db: DatabaseAdapter,
  workspaceId: string,
  entityId: string,
  aliases: string[],
): Promise<number> {
  const ws = String(workspaceId ?? '').trim();
  const eid = String(entityId ?? '').trim();
  if (!ws) throw new Error('[entityAliases] workspaceId is required');
  if (!eid) throw new Error('[entityAliases] entityId is required');

  const clean = normalizeAliases(aliases);
  if (clean.length === 0) return 0;

  const res = await db.query(
    `INSERT INTO content_entity_aliases (workspace_id, entity_id, alias)
     SELECT $1::uuid, $2::uuid, a
       FROM unnest($3::text[]) AS a
     ON CONFLICT (workspace_id, entity_id, alias) DO NOTHING
     RETURNING alias`,
    [ws, eid, clean],
  );
  return res.rows?.length ?? 0;
}

/** 读取指定租户对某主体的全部私有别名 */
export async function listPrivateEntityAliases(
  db: DatabaseAdapter,
  workspaceId: string,
  entityId: string,
): Promise<string[]> {
  const ws = String(workspaceId ?? '').trim();
  const eid = String(entityId ?? '').trim();
  if (!ws || !eid) return [];

  const res = await db.query(
    `SELECT alias
       FROM content_entity_aliases
      WHERE workspace_id = $1::uuid
        AND entity_id = $2::uuid
      ORDER BY created_at ASC, alias ASC`,
    [ws, eid],
  );
  return (res.rows ?? []).map((r: any) => String(r.alias));
}

/** 合并公共别名 + 当前租户私有别名（显式按 workspace_id 过滤） */
export async function getMergedEntityAliases(
  db: DatabaseAdapter,
  workspaceId: string,
  entityId: string,
  publicAliases: string[] = [],
): Promise<string[]> {
  const priv = await listPrivateEntityAliases(db, workspaceId, entityId);
  return normalizeAliases([...publicAliases, ...priv]);
}

/** 按私有别名查找当前租户可见的主体 ID */
export async function findEntityIdByPrivateAlias(
  db: DatabaseAdapter,
  workspaceId: string,
  alias: string,
): Promise<string | null> {
  const ws = String(workspaceId ?? '').trim();
  const a = String(alias ?? '').trim();
  if (!ws || !a) return null;

  const res = await db.query(
    `SELECT entity_id::text AS entity_id
       FROM content_entity_aliases
      WHERE workspace_id = $1::uuid
        AND alias = $2
      LIMIT 1`,
    [ws, a],
  );
  return res.rows?.[0]?.entity_id ?? null;
}
