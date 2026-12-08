import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, it, expect, vi } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { importDashboard } from '../../../src/modules/content-library/sources/dashboard/import.js';
import { planDashboard } from '../../../src/modules/content-library/sources/dashboard/plan.js';
import { knowledgeViewRoutes } from '../../../src/modules/content-library/routes/views.js';

const [home, scope, side, foreign] = Array.from({ length: 4 }, () => randomUUID());
let bank: string,
  current = home,
  fixture: Awaited<ReturnType<typeof routingTestDatabase>>;
const app = Fastify();
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (req: any) => {
    req.auth = { workspace: { id: current }, user: { id: 'reader' } };
  },
}));
vi.mock('../../../src/kernel/workspace/index.js', async (orig) => ({
  ...(await orig<object>()),
  withWorkspaceTx: async (id: string, fn: Function) => {
    const db = await fixture.pool.connect();
    try {
      await db.query('BEGIN READ ONLY');
      await db.query("SET LOCAL app.workspace_id='" + id + "'");
      const value = await fn(db);
      expect((await db.query('SHOW transaction_read_only')).rows[0].transaction_read_only).toBe('on');
      return value;
    } finally {
      await db.query('ROLLBACK');
      db.release();
    }
  },
}));
function snapshot() {
  const route = (id: string, subject: string) => ({
    id,
    lineId: 'preferred-' + id,
    canonicalSubject: subject,
    canonicalConcept: '验收',
    conceptGroup: '交付',
    dimension: '战术',
    goal: '交付验收',
    priority: 1,
    signal: 'high',
    subjectsAny: [subject],
    matchAny: ['验收'],
  });
  const group = (id: string, r: string) => ({
    id,
    title: id,
    description: '',
    objectives: [
      {
        id: 'goal-' + id,
        title: '目标' + id,
        target: '交付',
        krs: [{ id: 'kr-' + id, title: '关键结果' + id, target: '交付', routeIds: [r] }],
      },
    ],
  });
  return {
    domains: [
      { id: 'beike', name: '甲域', subjects: ['海港'] },
      { id: 'jiangsu', name: '乙域', subjects: ['山城'] },
    ],
    aliases: {},
    overrides: {},
    pins: {},
    pinSources: {},
    lenses: {},
    routes: [route('a', '海港'), route('b', '山城')],
    okr: { groups: [group('beike', 'a'), group('jiangsu-bank', 'b')] },
  };
}
const get = (ws: string, s?: string) =>
  app.inject({
    method: 'GET',
    url: '/api/v1/knowledge/okr-coverage?workspaceId=' + ws + (s ? '&scopeId=' + s : ''),
  });
beforeAll(async () => {
  fixture = await routingTestDatabase([home]);
  const db = fixture.pool;
  await db.query(`ALTER TABLE workspaces ALTER COLUMN id SET DEFAULT gen_random_uuid(), ADD COLUMN owner_id uuid DEFAULT gen_random_uuid(), ADD COLUMN name text, ADD COLUMN is_shared boolean DEFAULT false;
 CREATE TABLE workspace_members(workspace_id uuid,user_id uuid,role text,PRIMARY KEY(workspace_id,user_id));
 UPDATE workspaces SET slug='default'; INSERT INTO workspace_members SELECT id,owner_id,'owner' FROM workspaces;
 CREATE TABLE mn_scopes(id uuid PRIMARY KEY,workspace_id uuid);
 ALTER TABLE assets ADD COLUMN created_at timestamptz, ADD COLUMN updated_at timestamptz;
 ALTER TABLE v_question_ledger ADD COLUMN source text,ADD COLUMN created_at timestamptz,ADD COLUMN updated_at timestamptz,ADD COLUMN display_state text,ADD COLUMN proposed_relation_count integer`);
  const c = await db.connect();
  try {
    await c.query('BEGIN');
    const plan = planDashboard(snapshot());
    expect((await importDashboard(c, plan)).workspaceCreated).toBe(true);
    expect(await importDashboard(c, plan)).toEqual({
      workspaceCreated: false,
      inserted: { beike: 0, jiangsu: 0 },
    });
    await c.query('COMMIT');
  } finally {
    c.release();
  }
  bank = (await db.query("SELECT id FROM workspaces WHERE slug='99wiki'")).rows[0].id;
  await db.query('INSERT INTO mn_scopes VALUES($1,$2),($3,$2),($4,$5)', [scope, home, side, foreign, bank]);
  for (const [id, s, level] of [
    ['d1', scope, 'public'],
    ['d2', scope, 'public'],
    ['d3', side, 'public'],
    ['s', scope, 'secret'],
  ]) {
    await db.query(
      "INSERT INTO assets(workspace_id,id,title,source_kind,confidentiality,metadata) VALUES($1,$2,'海港验收','document',$3,$4)",
      [home, id, level, { scopeId: s }],
    );
    await db.query("INSERT INTO content_document_candidates VALUES($1,$2,'cited')", [home, id]);
  }
  await app.register(knowledgeViewRoutes, { prefix: '/api/v1/knowledge' });
});
afterAll(async () => {
  await app.close();
  await fixture?.close();
});
it('同名概念按工作区 UUID 解析，公开与范围门控先于覆盖度计数', async () => {
  current = home;
  const scoped = await get(home, scope);
  expect(scoped.statusCode, scoped.body).toBe(200);
  const kr = scoped.json().data.objectives[0].krs[0];
  expect(kr).toMatchObject({
    id: 'kr-beike',
    status: 'partial',
    activeAnchors: 1,
    linkCount: 1,
    strongLinks: 0,
  });
  expect(kr.anchors[0].links[0]).toMatchObject({ memberCount: 2, preferred: true });
  expect((await get(home)).json().data.summary).toEqual({ total: 1, covered: 1, partial: 0, missing: 0 });
  expect((await get(bank)).statusCode).toBe(403);
  expect((await get(home, foreign)).statusCode).toBe(404);
  current = bank;
  const other = (await get(bank)).json().data.objectives[0].krs[0];
  expect(other).toMatchObject({ id: 'kr-jiangsu-bank', status: 'missing', activeAnchors: 1, linkCount: 0 });
  expect(other.anchors[0].topicId).not.toBe(kr.anchors[0].topicId);
});

it('单个 KR 镜像只返回所选项的计数，按当前会话拒绝跨区读取', async () => {
  const read = (id: string) => app.inject({
    method: 'GET',
    url: '/api/v1/knowledge/okr-coverage/goal-beike/' + id + '?workspaceId=' + home,
  });
  current = home;
  const item = await read('kr-beike');
  expect(item.statusCode).toBe(200);
  expect(item.json()).toEqual({ data: { id: 'kr-beike', status: 'covered', linkCount: 1 } });
  expect((await read('unknown')).statusCode).toBe(404);
  current = bank;
  expect((await read('kr-beike')).statusCode).toBe(403);
});
