import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { attachTopic, createEntry } from '../../../src/kernel/registry/index.js';
import { routeKey } from '../../../src/modules/content-library/storylines/ruleRouting.js';
import { knowledgeRoutes } from '../../../src/modules/content-library/routes/knowledge.js';
import { knowledgeViewRoutes } from '../../../src/modules/content-library/routes/views.js';

const owner = randomUUID(),
  other = randomUUID(),
  scope = randomUUID(),
  otherScope = randomUUID();
const views = ['graph', 'storylines', 'pivot', 'timeline', 'nodes'];
const route = routeKey('capacity');
const app = Fastify();
let fixture: Awaited<ReturnType<typeof routingTestDatabase>>;
let topicId: string;
vi.mock('../../../src/services/auth/sessions.js', () => ({
  SESSION_COOKIE_NAME: 'cp_session',
  resolveSession: async (token: string) => {
    if (![owner, other, 'no-selection'].includes(token)) return null;
    return {
      user: { id: 'member' },
      currentWorkspace: token === 'no-selection' ? null : { id: token },
      workspaces: [],
    };
  },
}));
vi.mock('../../../src/kernel/workspace/index.js', async (original) => ({
  ...(await original<object>()),
  withWorkspaceTx: async (id: string, run: Function) => {
    const client = await fixture.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL app.workspace_id='${id}'`);
      const value = await run(client);
      expect((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only).toBe('on');
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },
}));
const get = (path: string, token = owner) =>
  app.inject({
    method: 'GET',
    url: '/api/v1/knowledge/' + path,
    headers: { authorization: 'Bearer ' + token },
  });
beforeAll(async () => {
  fixture = await routingTestDatabase([owner, other]);
  const db = fixture.pool;
  await db.query(`CREATE TABLE mn_scopes(id uuid PRIMARY KEY, workspace_id uuid);
    ALTER TABLE assets ADD COLUMN created_at timestamptz, ADD COLUMN updated_at timestamptz;
    ALTER TABLE v_question_ledger ADD COLUMN source text, ADD COLUMN updated_at timestamptz, ADD COLUMN created_at timestamptz,
      ADD COLUMN display_state text, ADD COLUMN proposed_relation_count integer`);
  await db.query('INSERT INTO mn_scopes VALUES ($1,$2),($3,$4)', [scope, owner, otherScope, other]);
  const subject = await createEntry(db, owner, {
    name: '试点团队',
    kind: 'entity',
    role: 'subject',
    state: 'confirmed',
  });
  const topic = await createEntry(db, owner, { name: '运力', kind: 'topic', state: 'confirmed' });
  topicId = topic.id;
  const axis = await createEntry(db, owner, { name: '专项组', kind: 'axis', axis: 'people', state: 'confirmed' });
  await attachTopic(db, owner, topic.id, axis.id, 'active');
  await db.query(
    "INSERT INTO content_dashboard_config(workspace_id,kind,external_id,data) VALUES ($1,'domain','test',$2)",
    [owner, { name: '试点域', subjects: ['试点团队'] }],
  );
  await db.query(
    "INSERT INTO content_document_facets VALUES ($1,'same','city','上海'),($1,'same','city','北京')",
    [owner],
  );
  for (const [key, signal] of [
    ['capacity', 'high'],
    ['extra', 'mid'],
  ]) {
    await db.query("INSERT INTO content_dashboard_config VALUES ($1,'route',$2,$3,$4,$5)", [
      owner,
      key,
      { signal, priority: key === 'capacity' ? 10 : 2, subjectsAny: ['试点团队'], matchAny: ['增加'] },
      topic.id,
      subject.id,
    ]);
  }
  for (const [id, confidentiality, title] of [
    ['same', 'public', '试点团队增加运力'],
    ['orphan', 'public', '独立资料'],
    ['held', 'secret', '不可见资料'],
  ]) {
    await db.query(
      `INSERT INTO assets(workspace_id,id,title,metadata,confidentiality,source_kind,signal_tier,updated_at)
      VALUES ($1,$2,$3,$4,$5,'document','high','2026-10-02T00:00:00Z')`,
      [
        owner,
        id,
        title,
        { scopeId: scope, archive: { documentDate: id === 'same' ? '2026-01-01' : null } },
        confidentiality,
      ],
    );
    await db.query("INSERT INTO content_document_candidates VALUES ($1,$2,'cited')", [owner, id]);
  }
  await db.query(
    "INSERT INTO assets(workspace_id,id,title,metadata,source_kind,confidentiality,updated_at) VALUES ($1,'same','试点团队增加车次',$2,'discussion','public','2026-10-03T00:00:00Z')",
    [other, { discussion: { scopeId: otherScope } }],
  );
  await db.query(
    `INSERT INTO v_question_ledger(workspace_id,id,text,scope_ids,source,updated_at,display_state,proposed_relation_count)
      VALUES ($1,'same','试点团队增加班次？',ARRAY[$2::uuid],'legacy','2026-10-05T00:00:00Z','degraded',2)`,
    [owner, scope],
  );
  await app.register(knowledgeRoutes, { prefix: '/api/v1/content-library' });
  await app.register(knowledgeViewRoutes, { prefix: '/api/v1/knowledge' });
});
afterAll(async () => {
  await app.close();
  await fixture?.close();
});

it('五类 HTTP 契约使用相同的来源、成员和真实更新日期', async () => {
  const out: Record<string, any> = {};
  for (const name of views) {
    const res = await get(name + '?scopeId=' + scope);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(Object.keys(body).sort()).toEqual(['data', 'meta']);
    expect(body.meta).toEqual({
      source: 'legacy',
      freshness: '2026-10-05T00:00:00.000Z',
      display_state: 'degraded',
      proposed_relation_count: 2,
    });
    out[name] = body.data;
  }
  expect(Object.fromEntries(views.map((v) => [v, Object.keys(out[v]).sort()]))).toMatchInlineSnapshot(`
    {
      "graph": [
        "diagnostics",
        "domains",
        "groups",
        "lines",
        "reviewCount",
        "subjects",
        "topics",
      ],
      "nodes": [
        "items",
        "limit",
        "offset",
        "total",
      ],
      "pivot": [
        "cells",
        "col",
        "cols",
        "countedPairs",
        "dimensions",
        "grandTotal",
        "pairCount",
        "row",
        "rows",
      ],
      "storylines": [
        "items",
        "limit",
        "offset",
        "total",
      ],
      "timeline": [
        "edges",
        "events",
        "lanes",
        "undated",
      ],
    }
  `);
  expect(out.graph.lines).toHaveLength(2);
  expect(out.graph.diagnostics.stable).toBe(2);
  expect(out.graph.subjects.map((s: any) => s.name)).toEqual(['试点团队']);
  expect(out.storylines.items.map((l: any) => [l.topicId, l.memberCount])).toEqual([
    [topicId, 2],
    [topicId, 2],
  ]);
  expect(out.pivot).toMatchObject({ row: 'subject', col: 'nodeType', pairCount: 4, grandTotal: 4 });
  expect(out.pivot.cells.map((c: any) => c.count)).toEqual([2, 2]);
  expect(out.nodes.total).toBe(3);
  expect(out.timeline.events.map((e: any) => e.id)).toEqual(['same']);
  expect(out.timeline.undated).toHaveLength(2);
  expect(out.timeline.events[0].lineKeys).toHaveLength(2);
  const detail = (await get('storylines/' + route + '?scopeId=' + scope)).json();
  expect(detail.data.members.map((m: any) => [m.kind, m.id]).sort()).toEqual([
    ['document', 'same'],
    ['meeting_question', 'same'],
  ]);
  expect((await get('nodes/same?kind=meeting_question&scopeId=' + scope)).json().data.title).toBe(
    '试点团队增加班次？',
  );
  expect((await get('nodes/orphan?kind=document')).json().data.reviewReason).toBe('subject');
});
it('来源筛选、搜索、翻页和透视行列适用于同一工作区快照', async () => {
  const filtered = await get('nodes?source=document&q=增加&limit=1');
  expect(filtered.json().data).toMatchObject({ total: 1, items: [{ kind: 'document', id: 'same' }] });
  expect(filtered.json().meta.freshness).toBe('2026-10-02T00:00:00.000Z');
  const page = (await get('nodes?limit=1&offset=1')).json().data;
  expect(page.total).toBe(3);
  expect(page.items).toHaveLength(1);
  const pivot = (await get('pivot?row=nodeType&col=month')).json();
  expect(pivot.data).toMatchObject({
    pairCount: 4,
    countedPairs: 2,
    grandTotal: 2,
    cells: [{ row: 'document', col: '2026-01', count: 2 }],
  });
  expect(pivot.meta.proposed_relation_count).toBe(0);
  const empty = await get('nodes?q=没有这个关键词');
  expect(empty.json().meta).toEqual({
    source: 'unknown',
    freshness: null,
    display_state: 'empty',
    proposed_relation_count: 0,
  });
  expect((await get('pivot?row=invalid')).statusCode).toBe(400);
  expect((await get('nodes?limit=0')).statusCode).toBe(400);
});
it('五个入口拒绝匿名、未选工作区、请求另一工作区及其私有范围', async () => {
  for (const name of views) {
    expect((await get(name, 'invalid')).statusCode).toBe(401);
    expect((await get(name, 'no-selection')).statusCode).toBe(403);
    expect((await get(name + '?workspaceId=' + other)).statusCode).toBe(403);
    expect((await get(name + '?scopeId=' + otherScope)).statusCode).toBe(404);
    expect((await get(name + '?scopeId=' + scope, other)).statusCode).toBe(404);
  }
  expect((await get('storylines/' + route, other)).statusCode).toBe(404);
  expect((await get('nodes/same?kind=discussion')).statusCode).toBe(404);
  expect((await get('nodes/held?kind=document')).statusCode).toBe(404);
  expect((await get('nodes/same?kind=discussion', other)).json().data.title).toBe('试点团队增加车次');
  expect((await get('nodes/same?kind=document', other)).statusCode).toBe(404);
});

it('领域、三轴挂载和多值切面可追溯，透视行列互换仍按成员配对计数', async () => {
  const graph = (await get('graph')).json().data;
  expect(graph.domains).toEqual([{ id: 'test', name: '试点域', subjectIds: [graph.subjects[0].id] }]);
  expect(graph.groups.find((g: any) => g.axis === 'people').lines).toHaveLength(2);
  for (const [row, col] of [
    ['people', 'city'],
    ['city', 'people'],
    ['domain', 'city'],
  ]) {
    const matrix = (await get('pivot?row=' + row + '&col=' + col)).json().data;
    expect(matrix).toMatchObject({ countedPairs: 2, grandTotal: 4, pairCount: 4 });
    expect(matrix.cells.map((c: any) => c.count)).toEqual([2, 2]);
  }
});
it('时间候选边使用带类型的来源键，清除日期后即时撤回', async () => {
  const meeting = randomUUID();
  await fixture.pool.query("INSERT INTO v_mn_meeting VALUES ($1,$2,'试点团队','2026-01-20T00:00:00Z')", [
    owner,
    meeting,
  ]);
  await fixture.pool.query('UPDATE v_question_ledger SET first_meeting=$2 WHERE workspace_id=$1', [
    owner,
    meeting,
  ]);
  try {
    const t = (await get('timeline')).json().data;
    expect(t.events.map((e: any) => e.kind)).toEqual(['document', 'meeting_question']);
    expect(t.edges).toHaveLength(2);
    for (const edge of t.edges)
      expect(edge).toMatchObject({ basis: 'temporal', from: t.events[0].key, to: t.events[1].key });
  } finally {
    await fixture.pool.query('UPDATE v_question_ledger SET first_meeting=NULL WHERE workspace_id=$1', [owner]);
  }
  expect((await get('timeline')).json().data.edges).toEqual([]);
});

it('私有工作区为空时五个视图都返回空集合和内核的 empty 元数据', async () => {
  for (const name of views) {
    const response = await get(name + '?source=document', other);
    expect(response.statusCode, response.body).toBe(200);
    const { data, meta } = response.json();
    expect(meta).toEqual({
      source: 'unknown',
      freshness: null,
      display_state: 'empty',
      proposed_relation_count: 0,
    });
    if (name === 'pivot')
      expect(data).toMatchObject({ rows: [], cols: [], cells: [], pairCount: 0, countedPairs: 0, grandTotal: 0 });
    if (name === 'graph')
      expect(data).toMatchObject({ domains: [], subjects: [], topics: [], groups: [], lines: [], reviewCount: 0 });
    if (name === 'timeline') expect(data).toEqual({ lanes: [], events: [], undated: [], edges: [] });
    if (name === 'storylines' || name === 'nodes') expect(data).toMatchObject({ items: [], total: 0 });
  }
});


it('能力预设与文档下钻拒绝页面工作区和会话工作区不一致的请求', async () => {
  for (const path of ['capability-project', 'cell']) {
    const result = await app.inject({
      method: 'GET',
      url: '/api/v1/content-library/matrix/' + path + '?workspaceId=' + other,
      headers: { authorization: 'Bearer ' + owner },
    });
    expect(result.statusCode).toBe(403);
  }
});
