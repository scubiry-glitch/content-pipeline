import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import Fastify from 'fastify';
import { getClient } from '../../../src/db/connection.js';
import { ingestTopicLineage } from '../../../src/modules/content-library/storylines/repository.js';

let tx: PoolClient;
let currentWs = '';
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (req: any) => { req.auth = { workspace: { id: currentWs } }; },
}));
vi.mock('../../../src/kernel/workspace/index.js', async (importOriginal) => ({
  ...await importOriginal<object>(),
  withWorkspaceTx: async (_ws: string, work: (db: PoolClient) => unknown) => work(tx),
}));

// 故事线相关 DB 测试串行：有的会重放迁移（DDL），并行时会交叉加锁死锁
beforeEach(async () => { tx = await getClient(); await tx.query('BEGIN'); await tx.query('SELECT pg_advisory_xact_lock(7006)'); });
afterEach(async () => { await tx.query('ROLLBACK'); tx.release(); });

it('故事线因果接口：线内时序边、域判定、跨工作区不可见', async () => {
  const { knowledgeRoutes } = await import('../../../src/modules/content-library/routes/knowledge.js');
  const { rows } = await tx.query('SELECT id FROM workspaces ORDER BY id LIMIT 2');
  const [wsA, wsB] = [rows[0].id, rows[1].id];
  const scopeId = randomUUID();
  const [m1, m2, m3, m4] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const line = (topic: string, chain: any[]) => ({ topic, birthMeetingId: chain[0].meeting_id, healthState: 'alive' as const,
    lastActiveAt: chain.at(-1).at, chain, mentionCount: chain.length });
  await ingestTopicLineage(tx, { workspaceId: wsA, scopeId, topics: [
    line('前期议题', [{ meeting_id: m1, role: 'birth', at: '2026-10-01T00:00:00.000Z' }, { meeting_id: m2, role: 'decision', at: '2026-10-10T00:00:00.000Z' }]),
    line('后续议题', [{ meeting_id: m3, role: 'birth', at: '2026-10-20T00:00:00.000Z' }, { meeting_id: m4, role: 'mention', at: '2026-11-01T00:00:00.000Z' }]),
  ] });
  const { rows: [first] } = await tx.query(`SELECT id::text FROM content_storylines WHERE workspace_id=$1 AND label='前期议题' AND scope_id=$2`, [wsA, scopeId]);

  const app = Fastify();
  await app.register(knowledgeRoutes);
  currentWs = wsA;
  const lc = (await app.inject({ method: 'GET', url: `/storylines/${first.id}/causality` })).json();
  expect(lc.edges.map((e: any) => [e.kind, e.lagDays])).toEqual([['led_to_decision', 9]]);
  const dom = (await app.inject({ method: 'GET', url: `/causality/domain?scopeId=${scopeId}` })).json();
  expect(dom.shape).toBe('chain');
  expect(dom.lines.map((l: any) => l.label)).toEqual(['前期议题', '后续议题']);
  expect(dom.handoffs[0].gapDays).toBe(10);

  currentWs = wsB;
  expect((await app.inject({ method: 'GET', url: `/storylines/${first.id}/causality` })).statusCode).toBe(404);
  expect((await app.inject({ method: 'GET', url: `/causality/domain?scopeId=${scopeId}` })).json().shape).toBe('empty');
  await app.close();
});
