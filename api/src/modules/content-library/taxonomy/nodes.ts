import type { DatabaseAdapter } from '../types.js';

export interface NodeInput {
  kind: 'domain' | 'capability' | 'concept';
  name: string;
  parentId?: string;
  sourceAssetId?: string;
}

export async function listNodes(db: DatabaseAdapter, workspaceId: string) {
  return (await db.query(
    `SELECT n.*, a.pinned AS source_pinned FROM content_taxonomy_nodes n
     LEFT JOIN assets a ON (a.workspace_id, a.id) = (n.workspace_id, n.source_asset_id)
     WHERE n.workspace_id = $1 ORDER BY n.parent_id NULLS FIRST, n.name, n.id`, [workspaceId],
  )).rows;
}

export async function createNode(db: DatabaseAdapter, workspaceId: string, node: NodeInput) {
  const result = await db.query(
    `INSERT INTO content_taxonomy_nodes (workspace_id, kind, name, parent_id, source_asset_id)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [workspaceId, node.kind, node.name.trim(), node.parentId ?? null, node.sourceAssetId ?? null],
  );
  return result.rows[0];
}

export async function renameNode(db: DatabaseAdapter, workspaceId: string, id: string, name: string) {
  const result = await db.query(
    `UPDATE content_taxonomy_nodes
        SET aliases = CASE WHEN name <> $3 AND NOT name = ANY(aliases) THEN array_append(aliases,name) ELSE aliases END,
            name = $3
      WHERE workspace_id = $1 AND id = $2 RETURNING *`, [workspaceId, id, name.trim()],
  );
  return result.rows[0];
}

export async function setDocumentPin(db: DatabaseAdapter, workspaceId: string, id: string, pinned: boolean) {
  return (await db.query(
    'UPDATE assets SET pinned = $3 WHERE workspace_id = $1 AND id = $2 RETURNING id, pinned',
    [workspaceId, id, pinned],
  )).rows[0];
}
