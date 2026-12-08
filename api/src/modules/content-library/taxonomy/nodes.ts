import { createEntry, renameEntry } from '../../../kernel/registry/index.js';
import type { DatabaseAdapter } from '../types.js';

export interface NodeInput {
  kind: 'domain' | 'capability' | 'concept';
  name: string;
  parentId?: string;
  sourceAssetId?: string;
}

export async function listNodes(db: DatabaseAdapter, workspaceId: string) {
  return (await db.query(
    `SELECT n.*, a.pinned AS source_pinned FROM v_content_registry_taxonomy n
     LEFT JOIN assets a ON (a.workspace_id, a.id) = (n.workspace_id, n.source_asset_id)
     WHERE n.workspace_id = $1 ORDER BY n.parent_id NULLS FIRST, n.name, n.id`, [workspaceId],
  )).rows;
}

export async function createNode(db: DatabaseAdapter, workspaceId: string, node: NodeInput) {
  const role = {domain:null,capability:'domain',concept:'capability'}[node.kind];
  const parent = node.parentId ? (await db.query(
    'SELECT kind FROM v_content_registry_taxonomy WHERE workspace_id=$1 AND id=$2', [workspaceId,node.parentId],
  )).rows[0] : undefined;
  if ((role === null && node.parentId) || (role !== null && parent?.kind !== role)) {
    throw Object.assign(new Error('Invalid taxonomy hierarchy'),{code:'23514'});
  }
  const entry = await createEntry(db,workspaceId,{kind:'axis',role:node.kind,axis:'knowledge',name:node.name,
    parentId:node.parentId,state:'confirmed'});
  if (node.sourceAssetId) {
    await db.query('INSERT INTO content_registry_taxonomy_sources(workspace_id,node_id,asset_id) VALUES ($1,$2,$3)',
      [workspaceId,entry.id,node.sourceAssetId]);
  }
  return (await db.query('SELECT * FROM v_content_registry_taxonomy WHERE workspace_id=$1 AND id=$2',[workspaceId,entry.id])).rows[0];
}

export async function renameNode(db: DatabaseAdapter, workspaceId: string, id: string, name: string) {
  const taxonomyNode = (await db.query('SELECT id FROM v_content_registry_taxonomy WHERE workspace_id=$1 AND id=$2',[workspaceId,id])).rows[0];
  if (!taxonomyNode) return undefined;
  await renameEntry(db,workspaceId,id,name);
  return (await db.query('SELECT * FROM v_content_registry_taxonomy WHERE workspace_id=$1 AND id=$2',[workspaceId,id])).rows[0];
}

export async function setDocumentPin(db: DatabaseAdapter, workspaceId: string, id: string, pinned: boolean) {
  return (await db.query(
    'UPDATE assets SET pinned = $3 WHERE workspace_id = $1 AND id = $2 RETURNING id, pinned',
    [workspaceId, id, pinned],
  )).rows[0];
}
