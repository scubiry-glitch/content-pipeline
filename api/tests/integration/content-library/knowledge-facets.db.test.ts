import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import { getClient } from '../../../src/db/connection.js';
import { EntityResolver } from '../../../src/modules/content-library/index.js';
import { addFacet, listFacets, listReviews, decideReview } from '../../../src/modules/content-library/facets/repository.js';

it('keeps document facets and sticky entity review decisions workspace-local', async () => {
  const db = await getClient();
  await db.query('BEGIN');
  try {
    const { rows: [ws] } = await db.query('SELECT id FROM workspaces LIMIT 1');
    const outside = randomUUID(), asset = randomUUID();
    await db.query("INSERT INTO assets(id,title,content_type,workspace_id) VALUES ($1,'Facet test','txt',$2)", [asset, ws.id]);
    await addFacet(db, ws.id, asset, 'program', 'Pilot');
    await addFacet(db, ws.id, asset, 'program', 'Pilot');
    expect(await listFacets(db, ws.id, asset)).toHaveLength(1);
    expect(await listFacets(db, outside, asset)).toEqual([]);
    const resolver = new EntityResolver(db, { embed: async () => [], embedBatch: async () => [] });
    const input = { canonicalName: asset, entityType: 'company' as const, metadata: {}, aliases: [] };
    const entity = await resolver.resolveAndRegister(input, { sourceAssetId: asset });
    expect((await listReviews(db, ws.id, 'pending')).map(x => x.entity_id)).toContain(entity.id);
    expect(await decideReview(db, outside, entity.id, 'rejected')).toBeUndefined();
    expect((await decideReview(db, ws.id, entity.id, 'confirmed')).status).toBe('confirmed');
    await resolver.resolveAndRegister(input, { sourceAssetId: asset });
    expect(await decideReview(db, ws.id, entity.id, 'rejected')).toBeUndefined();
    expect((await listReviews(db, ws.id, 'confirmed')).map(x => x.entity_id)).toContain(entity.id);
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
});
