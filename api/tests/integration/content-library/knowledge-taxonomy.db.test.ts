import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { getClient } from '../../../src/db/connection.js';
import { createNode, renameNode, setDocumentPin } from '../../../src/modules/content-library/taxonomy/nodes.js';

it('preserves node ids, checks parent kind/workspace, and protects pinned source text', async () => {
  const tx = await getClient();
  await tx.query('BEGIN');
  try {
    const { rows: [ws] } = await tx.query('SELECT id FROM workspaces LIMIT 1');
    const asset = randomUUID();
    await tx.query("INSERT INTO assets(id, title, content, content_type, workspace_id) VALUES ($1,'foundation','original','txt',$2)", [asset, ws.id]);
    await setDocumentPin(tx, ws.id, asset, true);
    const root = await createNode(tx, ws.id, {kind: 'domain', name: asset, sourceAssetId: asset});
    const child = await createNode(tx, ws.id, {kind: 'capability', name: 'Analysis', parentId: root.id});
    await createNode(tx, ws.id, {kind: 'concept', name: 'Evidence', parentId: child.id});
    const renamed = await renameNode(tx, ws.id, root.id, 'Updated ' + asset);
    expect(renamed.id).toBe(root.id);
    expect(renamed.aliases).toContain(asset);
    expect(await renameNode(tx, randomUUID(), root.id, 'outside')).toBeUndefined();
    expect(await setDocumentPin(tx, randomUUID(), asset, false)).toBeUndefined();
    await tx.query('SAVEPOINT invalid_parent');
    await expect(createNode(tx, ws.id, {kind: 'concept', name: 'Wrong parent', parentId: root.id})).rejects.toThrow();
    await tx.query('ROLLBACK TO invalid_parent');
    await tx.query('SAVEPOINT pinned_write');
    await expect(tx.query("UPDATE assets SET content='replacement' WHERE id=$1", [asset])).rejects.toThrow(/pinned/);
    await tx.query('ROLLBACK TO pinned_write');
    await setDocumentPin(tx, ws.id, asset, false);
    await tx.query("UPDATE assets SET content='replacement' WHERE id=$1", [asset]);
  } finally {
    await tx.query('ROLLBACK');
    tx.release();
  }
});
