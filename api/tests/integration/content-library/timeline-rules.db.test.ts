import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { knowledgeViewRoutes } from '../../../src/modules/content-library/routes/views.js';

const ws = randomUUID(),
  other = randomUUID(),
  scope = randomUUID(),
  outside = randomUUID(),
  id = randomUUID();
let fixture: Awaited<ReturnType<typeof routingTestDatabase>>;
vi.mock('../../../src/services/auth/sessions.js', () => ({
  SESSION_COOKIE_NAME: 'test',
  resolveSession: async (token: string) =>
    [ws, other].includes(token)
      ? { user: { id: 'tester' }, currentWorkspace: { id: token }, workspaces: [] }
      : null,
}));
vi.mock('../../../src/kernel/workspace/index.js', async (orig) => ({
  ...(await orig<object>()),
  withWorkspaceTx: async (active: string, fn: Function) => {
    const db = await fixture.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL app.workspace_id='" + active + "'");
      const result = await fn(db);
      await db.query('COMMIT');
      return result;
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    } finally {
      db.release();
    }
  },
}));
const app = Fastify();
function request(method: 'GET' | 'PUT' | 'DELETE', path: string, query: string, payload?: object, token = ws) {
  return app.inject({
    method,
    url: '/api/v1/knowledge/timeline/' + path + query,
    payload,
    headers: { authorization: 'Bearer ' + token },
  });
}
const rule = { name: '验收跟进', type: 'group-keyword', keywords: ['验收'], groupIds: ['g1'], enabled: true };
const put = (body: object, revision: number, token = ws) =>
  request('PUT', 'rules/' + id, '?workspaceId=' + token, { ...body, revision }, token);
const remove = (revision: number, token = ws) =>
  request('DELETE', 'rules/' + id, '?workspaceId=' + token + '&revision=' + revision, undefined, token);
const list = async (token = ws, q = '') =>
  (await request('GET', 'rules', '?workspaceId=' + token + q, undefined, token)).json().data;
async function seed(active: string, scopeId: string, key: string, groupId: string, meta: object = {}) {
  await fixture.pool.query(
    "INSERT INTO assets(workspace_id,id,title,source_kind,metadata,confidentiality) VALUES ($1,$2,$2,'discussion',$3,'public')",
    [
      active,
      key,
      {
        discussion: {
          groupId,
          scopeId,
          keywords: ['验收'],
          timeline: [{ date: '2026-01-02', summary: '测试' }],
          ...meta,
        },
      },
    ],
  );
}
beforeAll(async () => {
  fixture = await routingTestDatabase([ws, other]);
  const db = fixture.pool;
  await db.query(`CREATE TABLE mn_scopes(id uuid PRIMARY KEY,workspace_id uuid);
   ALTER TABLE assets ADD COLUMN updated_at timestamptz,ADD COLUMN created_at timestamptz;
   ALTER TABLE v_question_ledger ADD COLUMN source text,ADD COLUMN updated_at timestamptz,ADD COLUMN created_at timestamptz,ADD COLUMN display_state text,ADD COLUMN proposed_relation_count integer`);
  await db.query('INSERT INTO mn_scopes VALUES ($1,$2),($3,$4)', [scope, ws, outside, other]);
  await db.query(
    "INSERT INTO content_dashboard_config(workspace_id,kind,external_id,data) VALUES ($1,'pin',$2,'{}')",
    [ws, id],
  );
  await seed(ws, scope, 'older', 'g1');
  await seed(ws, scope, 'other-group', 'g2');
  await seed(ws, scope, 'dm', 'g1', { isDM: true });
  await seed(other, outside, 'foreign', 'g1');
  await app.register(knowledgeViewRoutes, { prefix: '/api/v1/knowledge' });
});
afterAll(async () => {
  await app.close();
  await fixture?.close();
});
it('迁移前只读，升级后规则重放、并发修订、启停和动态匹配均按工作区生效', async () => {
  expect((await put(rule, 0)).statusCode).toBe(409);
  expect(await list()).toMatchObject({ editable: false, rules: [] });
  const ddl = readFileSync('src/modules/content-library/migrations/027-timeline-rule-kind.sql', 'utf8');
  await fixture.pool.query(ddl);
  await fixture.pool.query(ddl);
  for (let i = 0; i < 2; i++) expect((await put(rule, 0)).json()).toMatchObject({ id, revision: 1 });
  const emptyScope = randomUUID();
  await fixture.pool.query('INSERT INTO mn_scopes VALUES ($1,$2)', [emptyScope, ws]);
  const emptyMatches = (await request('GET', 'rules', '?scopeId=' + emptyScope)).json();
  expect(emptyMatches.data.rules[0].matches).toEqual([]);
  expect(emptyMatches.meta.display_state).toBe('ok');
  expect(emptyMatches.meta.freshness).toBe(emptyMatches.data.rules[0].updatedAt);
  const hits = async (q = '') => (await list(ws, q)).rules[0].matches.map((m: any) => m.id);
  expect(await hits()).toEqual(['older']);
  await seed(ws, scope, 'new', 'g1');
  expect(await hits('&scopeId=' + scope)).toEqual(['new', 'older']);
  const chains = (await request('GET', 'chains', '?scopeId=' + scope)).json().data.chains;
  expect(chains.find((c: any) => c.id === 'new').ruleIds).toEqual([id]);
  expect(chains.find((c: any) => c.id === 'other-group').ruleIds).toEqual([]);
  const sibling = randomUUID();
  await fixture.pool.query('INSERT INTO mn_scopes VALUES ($1,$2)', [sibling, ws]);
  await seed(ws, sibling, 'outside-scope', 'g1');
  expect(await hits('&scopeId=' + scope)).toEqual(['new', 'older']);
  expect(await hits('&scopeId=' + sibling)).toEqual(['outside-scope']);
  const cross = { ...rule, type: 'cross-group-keyword', groupIds: [] };
  expect((await put(cross, 1)).statusCode).toBe(200);
  expect(await hits()).toEqual(['new', 'older', 'other-group', 'outside-scope']);
  const changes = await Promise.all(['甲', '乙'].map((name) => put({ ...cross, name, enabled: false }, 2)));
  expect(changes.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(await hits()).toEqual([]);
  expect((await request('GET', 'rules', '?workspaceId=' + other)).statusCode).toBe(403);
  expect((await list(other)).rules).toEqual([]);
  expect((await remove(3, other)).statusCode).toBe(404);
  expect((await put({ ...rule, groupIds: [] }, 3)).statusCode).toBe(400);
  expect((await remove(1)).statusCode).toBe(409);
  expect((await remove(3)).statusCode).toBe(200);
  expect((await list()).rules).toEqual([]);
  expect(
    (
      await fixture.pool.query(
        'SELECT kind FROM content_dashboard_config WHERE workspace_id=$1 AND external_id=$2',
        [ws, id],
      )
    ).rows,
  ).toEqual([{ kind: 'pin' }]);
  expect((await request('GET', 'chains', '?scopeId=' + scope)).json().data.chains).toHaveLength(3);
});
it('普通角色只能读取当前工作区的规则，跨区修改为零，未选择工作区不可读', async () => {
  const ddl = readFileSync('src/modules/content-library/migrations/027-timeline-rule-kind.sql', 'utf8'),
    db = await fixture.pool.connect();
  try {
    await db.query('BEGIN');
    await db.query(ddl);
    await db.query(
      "INSERT INTO content_dashboard_config(workspace_id,kind,external_id,data) SELECT unnest($1::uuid[]),'timeline_rule','rls','{}'::jsonb",
      [[ws, other]],
    );
    const role = 'time_test_' + randomUUID().replaceAll('-', '');
    await db.query('CREATE ROLE ' + role + ' NOLOGIN NOSUPERUSER NOBYPASSRLS');
    await db.query('GRANT USAGE ON SCHEMA ' + fixture.schema + ' TO ' + role);
    await db.query('GRANT SELECT,UPDATE,INSERT ON content_dashboard_config TO ' + role);
    await db.query('SET LOCAL ROLE ' + role);
    for (const active of [ws, other, '']) {
      await db.query("SELECT set_config('app.workspace_id',$1,true)", [active]);
      expect(
        (
          await db.query(
            "SELECT workspace_id FROM content_dashboard_config WHERE kind='timeline_rule' AND external_id='rls'",
          )
        ).rows,
      ).toEqual(active ? [{ workspace_id: active }] : []);
    }
    await db.query("SELECT set_config('app.workspace_id',$1,true)", [ws]);
    expect(
      (
        await db.query(
          "UPDATE content_dashboard_config SET data='{}' WHERE workspace_id=$1 AND kind='timeline_rule'",
          [other],
        )
      ).rowCount,
    ).toBe(0);
    await expect(
      db.query(
        "INSERT INTO content_dashboard_config(workspace_id,kind,external_id,data) VALUES ($1,'timeline_rule','denied','{}')",
        [other],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
});
