import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import Fastify from 'fastify';
import { getClient } from '../../../src/db/connection.js';

let tx: PoolClient;
let currentWs = '';
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (req: any) => { req.auth = { workspace: { id: currentWs } }; },
}));
vi.mock('../../../src/kernel/workspace/index.js', async (importOriginal) => ({
  ...await importOriginal<object>(),
  withWorkspaceTx: async (_ws: string, work: (db: PoolClient) => unknown) => work(tx),
}));

beforeEach(async () => { tx = await getClient(); await tx.query('BEGIN'); });
afterEach(async () => { await tx.query('ROLLBACK'); tx.release(); });

it('跨源检索与共识图：结果带来源，只返回本工作区（及共享工作区）的数据', async () => {
  const { knowledgeRoutes } = await import('../../../src/modules/content-library/routes/knowledge.js');
  const { rows } = await tx.query(`SELECT id FROM workspaces WHERE is_shared IS NOT TRUE ORDER BY id LIMIT 2`);
  expect(rows.length).toBe(2);
  const [wsA, wsB] = [rows[0].id, rows[1].id];
  const token = `跨源${randomUUID().slice(0, 8)}`;

  const addAsset = async (ws: string, title: string) => {
    const id = randomUUID();
    await tx.query(`INSERT INTO assets(id, title, content, content_type, workspace_id) VALUES ($1,$2,$3,'txt',$4)`,
      [id, title, `正文提到 ${token} 的进展`, ws]);
    return id;
  };
  const docA1 = await addAsset(wsA, `A 文档一 ${token}`);
  const docA2 = await addAsset(wsA, 'A 文档二');
  const docB = await addAsset(wsB, `B 文档 ${token}`);
  const fact = async (asset: string, object: string) => tx.query(
    `INSERT INTO content_facts(asset_id, subject, predicate, object, confidence, is_current) VALUES ($1,$2,'趋势',$3,0.8,true)`,
    [asset, token, object]);
  await fact(docA1, '上升');
  await fact(docA2, '企稳');
  await fact(docB, '上升');

  const expertB = `T-${randomUUID().slice(0, 8)}`;
  await tx.query(`INSERT INTO expert_profiles(expert_id, name, workspace_id) VALUES ($1,'B 的专家',$2)`, [expertB, wsB]);
  await tx.query(`INSERT INTO expert_knowledge_sources(expert_id, source_type, title, parsed_content) VALUES ($1,'note',$2,'私有笔记')`,
    [expertB, `B 专家笔记 ${token}`]);

  const app = Fastify();
  await app.register(knowledgeRoutes);
  const search = async (ws: string) => {
    currentWs = ws;
    const res = await app.inject({ method: 'GET', url: `/search?q=${encodeURIComponent(token)}` });
    expect(res.statusCode).toBe(200);
    return res.json();
  };

  const a = await search(wsA);
  expect(a.hits.length).toBeGreaterThan(0);
  expect(a.hits.every((h: any) => h.source.workspaceId === wsA)).toBe(true);
  expect(a.hits.map((h: any) => h.source.kind).sort()).toEqual(['document', 'document', 'fact', 'fact']);
  expect(a.hits.some((h: any) => h.source.id === docB || h.source.assetId === docB)).toBe(false);
  expect(a.hits.some((h: any) => h.source.kind === 'expert_knowledge')).toBe(false);

  const b = await search(wsB);
  expect(b.hits.every((h: any) => h.source.workspaceId === wsB)).toBe(true);
  const expertHit = b.hits.find((h: any) => h.source.kind === 'expert_knowledge');
  expect(expertHit.source).toMatchObject({ expertId: expertB, shared: false });

  currentWs = wsA;
  const graph = (await app.inject({ method: 'GET', url: `/consensus?q=${encodeURIComponent(token)}` })).json();
  expect(graph.summary).toEqual({ consensus: 0, disagreement: 1, single: 0 });
  expect(graph.nodes.map((n: any) => n.id).sort()).toEqual([docA1, docA2].sort());
  expect(graph.commentary).toEqual([]);

  expect((await app.inject({ method: 'GET', url: '/search?q=' })).statusCode).toBe(400);
  await app.close();
});
