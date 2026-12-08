import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { beforeAll, afterAll, it, expect, vi } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { knowledgeRoutes } from '../../../src/modules/content-library/routes/knowledge.js';
import { goldSnapshot } from '../../../src/modules/content-library/qc/goldStandards.js';
const ws = randomUUID(),
  other = randomUUID(),
  app = Fastify();
let active = ws;
let fixture: Awaited<ReturnType<typeof routingTestDatabase>>;
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (req: any) => {
    req.auth = { workspace: { id: active }, user: { id: 'reviewer' } };
  },
}));
vi.mock('../../../src/kernel/workspace/index.js', async (orig) => ({
  ...(await orig<object>()),
  withWorkspaceTx: async (id: string, fn: Function) => {
    const c = await fixture.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SET LOCAL app.workspace_id='" + id + "'");
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  },
}));
const ddl = (file: string) => readFileSync('src/modules/content-library/migrations/' + file, 'utf8');
const get = () => app.inject({ method: 'GET', url: '/qc/history?days=30&workspaceId=' + active });
const put = (targetId: string, workspaceId = active, score=4) =>
  app.inject({
    method: 'POST',
    url: '/qc/gold-standards?workspaceId=' + workspaceId,
    payload: {
      kind: 'document',
      targetId,
      title: '内部核对标杆',
      expectedScore: score,
      expectedTier: 'high',
      tags: ['content'],
      rubricNotes: '来源质量',
    },
  });
beforeAll(async () => {
  fixture = await routingTestDatabase([ws, other]);
  await fixture.pool.query(ddl('016-qc-daily.sql'));
  await app.register(knowledgeRoutes);
});
afterAll(async () => {
  await app.close();
  await fixture?.close();
});
it('旧库仍能读历史；幂等建表仅在隔离 schema，跨区与收紧密级均不泄露标题', async () => {
  const db = fixture.pool;
  expect((await get()).json()).toMatchObject({ editable: false, goldStandards: [], rubric: expect.any(Array) });
  expect((await put('source')).statusCode).toBe(409);
  for (let i = 0; i < 2; i++) await db.query(ddl('029-gold-standards.sql'));
  const rls = await db.query(
    "SELECT relrowsecurity,relforcerowsecurity,(SELECT count(*)::int FROM pg_policy WHERE polrelid=c.oid) AS policies FROM pg_class c WHERE c.oid='content_gold_standards'::regclass",
  );
  expect(rls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true, policies: 1 });
  await db.query(
    "INSERT INTO assets(workspace_id,id,title,source_kind,signal_tier,confidentiality,metadata) VALUES ($1,'source','样本','document','high','public',$2)",
    [ws, { archive: { signalScore: 4.3 } }],
  );
  await db.query("INSERT INTO content_document_candidates VALUES ($1,'source','cited')", [ws]);
  await db.query(
    "INSERT INTO content_qc_daily(workspace_id,day,overall,status,dimensions) SELECT $1,(now() AT TIME ZONE 'Australia/Sydney')::date-d,s,'ok','[]'::jsonb FROM (VALUES (31,5),(1,80),(0,85)) v(d,s)",
    [ws],
  );
  expect((await put('source', other)).statusCode).toBe(403);
  expect((await put('missing')).statusCode).toBe(404);
  const saved = await put('source');
  expect(saved.statusCode, saved.body).toBe(200);
  expect((await put('source')).json().id).toBe(saved.json().id);
  expect((await put('source',ws,3)).json()).toMatchObject({id:saved.json().id,expected_score:3});
  expect((await get()).json().evaluation.driftCount).toBe(1);
  await put('source');
  let report = (await get()).json();
  expect(report.rubric).toHaveLength(7);
  expect(report.history).toMatchObject({ windowDays: 2, deltaOverall: 5, trend: 'improving' });
  expect(report.evaluation).toMatchObject({ evaluated: 1, matched: 1, driftCount: 0 });
  expect(goldSnapshot(report)[0]).toMatchObject({ key: 'gold_content', score: 100, raw: { num: 1, den: 1 } });
  await db.query("UPDATE assets SET signal_tier='low' WHERE workspace_id=$1", [ws]);
  report = (await get()).json();
  expect(report.evaluation.driftCount).toBe(1);
  expect(goldSnapshot(report)[0]).toMatchObject({
    key: 'gold_content',
    status: 'warn',
    raw: { num: 0, den: 1 },
  });
  active = other;
  expect((await put('source')).statusCode).toBe(404);
  expect((await get()).json().goldStandards).toHaveLength(0);
  expect(
    (
      await app.inject({
        method: 'DELETE',
        url: '/qc/gold-standards/' + saved.json().id + '?workspaceId=' + other,
      })
    ).statusCode,
  ).toBe(404);
  active = ws;
  await db.query("UPDATE assets SET confidentiality='internal' WHERE workspace_id=$1", [ws]);
  const hidden = await get();
  expect(hidden.body).not.toContain('内部核对标杆');
  expect(hidden.json().evaluation.total).toBe(0);
  expect(
    (
      await app.inject({
        method: 'DELETE',
        url: '/qc/gold-standards/' + saved.json().id + '?workspaceId=' + ws,
      })
    ).statusCode,
  ).toBe(200);
});
it('非特权角色只读写当前工作区的金标准', async () => {
  const c = await fixture.pool.connect(),
    role = 'gold_' + randomUUID().replaceAll('-', '');
  try {
    await c.query('BEGIN');
    await c.query(ddl('029-gold-standards.sql'));
    await c.query('CREATE ROLE ' + role + ' NOLOGIN NOSUPERUSER NOBYPASSRLS');
    await c.query('GRANT USAGE ON SCHEMA ' + fixture.schema + ' TO ' + role);
    await c.query('GRANT SELECT,INSERT,UPDATE,DELETE ON content_gold_standards TO ' + role);
    await c.query('SET LOCAL ROLE ' + role);
    for (const id of [ws, other]) {
      await c.query("SELECT set_config('app.workspace_id',$1,true)", [id]);
      await c.query(
        "INSERT INTO content_gold_standards(workspace_id,kind,target_id,title) VALUES ($1,'document','same','sample')",
        [id],
      );
    }
    for (const id of [ws, other, '']) {
      await c.query("SELECT set_config('app.workspace_id',$1,true)", [id]);
      expect(
        (await c.query("SELECT workspace_id FROM content_gold_standards WHERE target_id='same'")).rows,
      ).toEqual(id ? [{ workspace_id: id }] : []);
    }
    await c.query("SELECT set_config('app.workspace_id',$1,true)", [ws]);
    expect((await c.query('DELETE FROM content_gold_standards WHERE workspace_id=$1', [other])).rowCount).toBe(
      0,
    );
    await expect(
      c.query(
        "INSERT INTO content_gold_standards(workspace_id,kind,target_id,title) VALUES ($1,'document','blocked','x')",
        [other],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
});
