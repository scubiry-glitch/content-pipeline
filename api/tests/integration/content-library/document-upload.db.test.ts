import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { assetRoutes } from '../../../src/routes/assets.js';
import { getClient } from '../../../src/db/connection.js';
import { AssetService } from '../../../src/services/asset.js';
import { TieredLoader } from '../../../src/modules/content-library/retrieval/tieredLoader.js';
import type { TierL1 } from '../../../src/modules/content-library/types.js';

let tx: PoolClient;
vi.mock('../../../src/middleware/auth.js', () => ({ authenticate: async () => {} }));
vi.mock('../../../src/kernel/workspace/index.js', async importOriginal => ({
  ...await importOriginal<object>(),
  withWorkspaceTx: async (_ws: string, work: (db: PoolClient) => unknown) => work(tx),
}));
vi.mock('../../../src/services/llm.js', () => ({ generateEmbedding: async () => { throw new Error('embedding unavailable'); }, generate: vi.fn() }));

it('uploads a document, retrieves its L1 and handles a retry with one event and no overwrite', async () => {
  tx = await getClient();
  await tx.query('BEGIN');
  try {
    const { rows: [ws] } = await tx.query('SELECT id FROM workspaces LIMIT 1');
    const assetService = new AssetService();
    const input = { title: randomUUID(), filename: 'pilot.docx', mimetype: 'application/octet-stream',
      workspaceId: ws.id, tags: ['pilot'], buffer: readFileSync('tests/fixtures/knowledge/sample.docx') };
    const app = Fastify();
    app.addHook('onRequest', async req => { req.auth = { workspace: ws, via: 'session' } as any; });
    await app.register(multipart);
    await app.register(assetRoutes, { prefix: '/api/v1/assets' });
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(input.buffer)]), input.filename);
    form.append('title', input.title);
    form.append('tags', 'pilot');
    const request = new Request('http://localhost/api/v1/assets', { method: 'POST', body: form });
    const response = await app.inject({ url: '/api/v1/assets', method: 'POST',
      headers: { 'content-type': request.headers.get('content-type')! }, payload: Buffer.from(await request.arrayBuffer()) });
    await app.close();
    expect(response.statusCode, response.body).toBe(201);
    const first = response.json();
    expect((await tx.query('SELECT embedding FROM assets WHERE id=$1', [first.id])).rows[0].embedding).toBeNull();
    await tx.query('UPDATE assets SET pinned=true WHERE id=$1', [first.id]);
    expect((await assetService.upload({ ...input, title: 'Retry' })).id).toBe(first.id);
    const loader = new TieredLoader(tx, { l0MaxChars: 100, l1MaxPoints: 5 } as any);
    const { data } = await loader.load(first.id, { level: 'L1' });
    expect(data.title).toBe(input.title);
    expect((data as TierL1).keyPoints).toEqual(['Pilot review recorded 42 orders.']);
    expect((data as TierL1).citations?.[0].unit).toBe('paragraph');
    expect((await tx.query("SELECT id FROM kernel_outbox WHERE workspace_id=$1 AND type='doc.ingested' AND payload->>'assetId'=$2",
      [ws.id, first.id])).rows).toHaveLength(1);
  } finally {
    await tx.query('ROLLBACK');
    tx.release();
  }
});
