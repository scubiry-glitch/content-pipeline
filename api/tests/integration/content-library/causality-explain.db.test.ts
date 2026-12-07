import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import Fastify from 'fastify';
import { getClient } from '../../../src/db/connection.js';
import { ingestTopicLineage } from '../../../src/modules/content-library/storylines/repository.js';
import type { LLMAdapter } from '../../../src/modules/content-library/types.js';

let tx: PoolClient;
let currentWs = '';
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (req: any) => { req.auth = { workspace: { id: currentWs } }; },
}));
vi.mock('../../../src/kernel/workspace/index.js', async (importOriginal) => ({
  ...await importOriginal<object>(),
  withWorkspaceTx: async (_ws: string, work: (db: PoolClient) => unknown) => work(tx),
}));

beforeEach(async () => {
  tx = await getClient();
  await tx.query('BEGIN');
  // 故事线相关 DB 测试串行：重放迁移是 DDL，并行时会交叉加锁死锁
  await tx.query('SELECT pg_advisory_xact_lock(7006)');
  await tx.query(readFileSync('src/modules/content-library/migrations/015-storyline-explanations.sql', 'utf8'));
});
afterEach(async () => { await tx.query('ROLLBACK'); tx.release(); });

it('机制解释：首次调用 1 次 LLM 并缓存；成员不变 0 次；成员变化重算；坏输出不缓存；域图读缓存不调 LLM', async () => {
  const { knowledgeRoutes } = await import('../../../src/modules/content-library/routes/knowledge.js');
  const { rows: [ws] } = await tx.query('SELECT id FROM workspaces ORDER BY id LIMIT 1');
  currentWs = ws.id;
  const scopeId = randomUUID();
  const [m1, m2, m3] = [randomUUID(), randomUUID(), randomUUID()];
  const chain = [
    { meeting_id: m1, role: 'birth', at: '2026-10-01T00:00:00.000Z' },
    { meeting_id: m2, role: 'mention', at: '2026-10-15T00:00:00.000Z' },
  ];
  const topic = (c: any[]) => ({ topic: '渠道定价', birthMeetingId: m1, healthState: 'alive' as const, lastActiveAt: c.at(-1).at, chain: c, mentionCount: c.length });
  await ingestTopicLineage(tx, { workspaceId: ws.id, scopeId, topics: [topic(chain)] });
  const { rows: [line] } = await tx.query(`SELECT id::text FROM content_storylines WHERE workspace_id=$1 AND scope_id=$2`, [ws.id, scopeId]);

  let calls = 0;
  let output = '';
  const llm: LLMAdapter = {
    complete: async () => { throw new Error('unused'); },
    completeWithSystem: async (_s, user) => { calls++; return output || user; },
  };
  const app = Fastify();
  await app.register(knowledgeRoutes, { llm });
  const explain = async () => (await app.inject({ method: 'POST', url: `/storylines/${line.id}/causality/explain` })).json();

  output = 'not json';
  const bad = await explain();
  expect(bad.status).toBe('failed');
  expect(calls).toBe(1);

  const ids = (await app.inject({ method: 'GET', url: `/storylines/${line.id}/causality` })).json().edges[0];
  output = JSON.stringify({ edges: [{ from: ids.from, to: ids.to, mechanism: '首次未决，两周后再提', confidence: 0.6 }] });
  const first = await explain();
  expect(first).toMatchObject({ status: 'generated', llmCalls: 1 });
  expect(first.edges[0].mechanism).toBe('首次未决，两周后再提');
  expect(calls).toBe(2);

  const again = await explain();
  expect(again).toMatchObject({ status: 'cached', llmCalls: 0, memberHash: first.memberHash });
  expect(calls).toBe(2);

  const graph = (await app.inject({ method: 'GET', url: `/causality/domain/graph?scopeId=${scopeId}` })).json();
  expect(graph.nodes).toEqual([expect.objectContaining({ id: line.id, edges: 1, explainedEdges: 1 })]);
  expect(calls).toBe(2);

  await ingestTopicLineage(tx, { workspaceId: ws.id, scopeId, topics: [topic([...chain, { meeting_id: m3, role: 'mention', at: '2026-11-01T00:00:00.000Z' }])] });
  output = '{"edges":[]}';
  const changed = await explain();
  expect(changed.status).toBe('generated');
  expect(changed.memberHash).not.toBe(first.memberHash);
  expect(calls).toBe(3);

  // 另一个工作区看不到这条线
  const { rows: [other] } = await tx.query('SELECT id FROM workspaces WHERE id <> $1 ORDER BY id LIMIT 1', [ws.id]);
  currentWs = other.id;
  expect((await app.inject({ method: 'POST', url: `/storylines/${line.id}/causality/explain` })).statusCode).toBe(404);
  expect(calls).toBe(3);
  await app.close();
});
