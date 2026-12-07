import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import Fastify from 'fastify';
import { getClient } from '../../../src/db/connection.js';
import { createNode } from '../../../src/modules/content-library/taxonomy/nodes.js';
import { addFacet } from '../../../src/modules/content-library/facets/repository.js';

let tx: PoolClient;
let currentWs = '';
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (req: any) => { req.auth = { workspace: { id: currentWs } }; },
}));
vi.mock('../../../src/kernel/workspace/index.js', async (importOriginal) => ({
  ...await importOriginal<object>(),
  withWorkspaceTx: async (_ws: string, work: (db: PoolClient) => unknown) => work(tx),
}));

it('矩阵接口：按工作区隔离，单元格可下钻，标注可增删', async () => {
  const { knowledgeRoutes } = await import('../../../src/modules/content-library/routes/knowledge.js');
  tx = await getClient();
  await tx.query('BEGIN');
  try {
    await tx.query(readFileSync('src/modules/content-library/migrations/014-capability-links.sql', 'utf8'));
    const { rows: wss } = await tx.query('SELECT id FROM workspaces ORDER BY id LIMIT 2');
    const [ws, other] = [wss[0].id, wss[1]?.id];
    currentWs = ws;
    const doc = randomUUID();
    const project = `项目-${randomUUID().slice(0, 8)}`;
    await tx.query("INSERT INTO assets(id, title, content, content_type, workspace_id) VALUES ($1,'矩阵文档','x','txt',$2)", [doc, ws]);
    const domain = await createNode(tx, ws, { kind: 'domain', name: `域-${doc}` });
    const cap = await createNode(tx, ws, { kind: 'capability', name: '能力甲', parentId: domain.id });
    await addFacet(tx, ws, doc, 'program', project);

    const app = Fastify();
    await app.register(knowledgeRoutes);
    const post = await app.inject({ method: 'POST', url: `/documents/${doc}/capabilities`, payload: { nodeId: domain.id } });
    expect(post.statusCode).toBe(404); // domain 不能直接挂文档
    expect((await app.inject({ method: 'POST', url: `/documents/${doc}/capabilities`, payload: { nodeId: cap.id } })).statusCode).toBe(200);

    const m = (await app.inject({ method: 'GET', url: '/matrix/capability-project' })).json();
    const row = m.rows.find((r: any) => r.capabilityId === cap.id);
    const col = m.projects.find((p: any) => p.label === project);
    expect(col.key).toBe(`program:${project.toLowerCase()}`);
    expect(row.cells.find((c: any) => c.projectKey === col.key).assetIds).toEqual([doc]);

    const cell = (await app.inject({ method: 'GET', url: `/matrix/cell?capabilityId=${cap.id}&projectKey=${encodeURIComponent(col.key)}` })).json();
    expect(cell.documents.map((d: any) => d.id)).toEqual([doc]);

    if (other) {
      currentWs = other;
      const m2 = (await app.inject({ method: 'GET', url: '/matrix/capability-project' })).json();
      expect(m2.rows.some((r: any) => r.capabilityId === cap.id)).toBe(false);
      currentWs = ws;
    }

    expect((await app.inject({ method: 'DELETE', url: `/documents/${doc}/capabilities/${cap.id}` })).statusCode).toBe(200);
    const m3 = (await app.inject({ method: 'GET', url: '/matrix/capability-project' })).json();
    expect(m3.rows.find((r: any) => r.capabilityId === cap.id).total).toBe(0);
    await app.close();
  } finally {
    await tx.query('ROLLBACK');
    tx.release();
  }
});
