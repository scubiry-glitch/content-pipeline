import { readFileSync } from 'node:fs';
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
let testingWrite = false;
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
      if (!testingWrite) expect((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only).toBe('on');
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
    ALTER TABLE v_question_ledger ADD COLUMN last_meeting uuid, ADD COLUMN source text, ADD COLUMN updated_at timestamptz, ADD COLUMN created_at timestamptz,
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
        "canIndex",
        "diagnostics",
        "domains",
        "editing",
        "groups",
        "indexChoices",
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
        "coverage",
        "dimensions",
        "grandTotal",
        "months",
        "nodeCount",
        "pairCount",
        "row",
        "rows",
        "unroutedNodes",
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
  expect(out.graph.editing).toMatchObject({moveLine:false,moveDomain:false});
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
  await fixture.pool.query("INSERT INTO assets(workspace_id,id,confidentiality) VALUES ($1,$2,'internal')",[owner,meeting]);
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

it('稳定线键在落库前可移线，人工主体跨重建保留，改名和移领域即时回读', async () => {
  const db = fixture.pool;
  for (let pass = 0; pass < 2; pass++) {
    for (const file of [
      'src/db/migrations/051-registry-subject-domain.sql',
      'src/modules/content-library/migrations/025-graph-subject-assignments.sql',
    ])
      await db.query(readFileSync(file, 'utf8'));
  }
  const newSubject = await createEntry(db, owner, {
    kind: 'entity',
    role: 'subject',
    name: '调度团队',
    state: 'confirmed',
  });
  const domain = await createEntry(db, owner, {
    kind: 'axis',
    axis: 'knowledge',
    role: 'domain',
    name: '调度域',
    state: 'confirmed',
  });
  const foreign = await createEntry(db, other, {
    kind: 'entity',
    role: 'subject',
    name: '私有目标',
    state: 'confirmed',
  });
  const initial = (await get('graph?scopeId=' + scope)).json().data;
  const source = initial.subjects[0];
  const { key } = initial.lines[0];
  expect(initial.editing.subjects.map((s: any) => s.id)).toContain(newSubject.id);
  expect(initial.editing.domains.map((d: any) => d.id)).toContain(domain.id);
  expect(initial.editing.subjects.map((s: any) => s.id)).not.toContain(foreign.id);
  const patch = async (path: string, payload: object, query = '') => {
    testingWrite = true;
    try {
      return await app.inject({
        method: 'PATCH',
        url: '/api/v1/knowledge/' + path + '?workspaceId=' + owner + query,
        headers: { authorization: 'Bearer ' + owner },
        payload,
      });
    } finally {
      testingWrite = false;
    }
  };
  const line = 'storylines/' + encodeURIComponent(key) + '/subject';
  const move = (id: string, s = scope) => patch(line, { subjectId: id }, '&scopeId=' + s);
  expect((await move(foreign.id)).statusCode).toBe(404);
  expect((await move(newSubject.id, otherScope)).statusCode).toBe(404);
  expect((await patch('storylines/missing/subject', { subjectId: newSubject.id })).statusCode).toBe(404);
  for (let i = 0; i < 2; i++) expect((await move(newSubject.id)).statusCode).toBe(200);
  expect((await db.query('SELECT count(*)::int n FROM content_storyline_subject_assignments')).rows[0].n).toBe(
    1,
  );
  expect((await db.query('SELECT count(*)::int n FROM content_storylines')).rows[0].n).toBe(0);
  expect((await get('storylines/' + key)).json().data.subjectIds).toEqual([source.id]);
  expect((await patch('subjects/' + source.id + '/name', { name: '旧团队新名' })).statusCode).toBe(200);
  const renamed = (await get('graph')).json().data;
  expect(renamed.subjects.find((s: any) => s.id === source.id).name).toBe('旧团队新名');
  expect(renamed.domains[0].subjectIds).toContain(source.id);
  expect(
    (await db.query('SELECT alias FROM kernel_registry_aliases WHERE entry_id=$1', [source.id])).rows,
  ).toContainEqual({ alias: source.name });
  expect((await patch('subjects/' + source.id + '/domain', { domainId: foreign.id })).statusCode).toBe(404);
  expect((await patch('subjects/' + foreign.id + '/name', { name: '不允许' })).statusCode).toBe(404);
  expect((await patch('subjects/' + newSubject.id + '/domain', { domainId: domain.id })).statusCode).toBe(200);
  await db.query("UPDATE workspaces SET slug='graph-test' WHERE id=$1", [owner]);
  await fixture.runCli('graph-test', '--scope', scope, '--apply', '--full');
  const current = (await get('graph?scopeId=' + scope)).json().data;
  const moved = current.lines.find((l: any) => l.key === key);
  expect(moved.subjectIds).toEqual([newSubject.id]);
  expect(moved.dirtyReasons).toContain('与确认路由归属不一致');
  expect(moved.memberCount).toBe(initial.lines[0].memberCount);
  expect(current.domains.find((d: any) => d.id === domain.id).subjectIds).toEqual([newSubject.id]);
  const detail = (await get('storylines/' + key + '?scopeId=' + scope)).json().data;
  expect(detail.members.every((m: any) => m.title)).toBe(true);
});

it('时间轴沿用有效成员，同时给出主体、概念和信号；隔离其他范围',async()=>{
  const url='timeline/axis?source=document&scopeId='+scope;
  const axis=await get(url);expect(axis.statusCode,axis.body).toBe(200);
  const view=axis.json().data,base=(await get('timeline?source=document&scopeId='+scope)).json().data;
  for(const k of ['events','edges','undated'])expect(view[k]).toEqual(base[k]);
  expect(view.lanes.length).toBe(2);
  expect(view.lanes.every((l:any)=>l.subjects.length===1&&l.concepts.some((c:any)=>c.name==='专项组')&&l.tier==='high')).toBe(true);
  expect(view.lineEdges).toEqual([]);
  expect((await get(url,other)).statusCode).toBe(404);
});

it('从当前可见讨论的源事件读取时间链，保留日期缺失与事件出处',async()=>{
  const db=fixture.pool;
  const timeline=[{date:'2026-04-03',event:'复盘',summary:'回看',newFacts:['已验收'],newDecisions:[{id:'d',content:'发版'}],expertReview:{author:'评审',comment:'须回访'},decisionTracking:[{decision:'发版',actualOutcome:'完成'}],causation:{causedBy:['试点']}},
    {date:'',summary:'待补日期'},{date:'2026-04-01',event:'试点'}];
  try{
    for(const [id,kind,conf,flags] of [['chain','discussion','public',{}],['private','discussion','internal',{}],['dm','discussion','public',{isDM:true}]] as const){
      await db.query('INSERT INTO assets(workspace_id,id,title,source_kind,confidentiality,metadata) VALUES ($1,$2,$2,$3,$4,$5)',
        [owner,id,kind,conf,{discussion:{scopeId:scope,groupId:'g1',timeline,...flags}}]);
    }
    const r=await get('timeline/chains?scopeId='+scope);expect(r.statusCode,r.body).toBe(200);
    const {chains}=r.json().data;expect(chains.map((c:any)=>c.id)).toEqual(['chain']);
    const c=chains[0];expect(c.groupId).toBe('g1');
    expect(c.entries.map((e:any)=>e.ordinal)).toEqual([2,0,1]);
    expect(c.entries[1]).toMatchObject({event:'复盘',facts:['已验收'],decisions:['发版'],causedBy:['试点'],expertReview:{author:'评审',comment:'须回访'},tracking:[{decision:'发版',actualOutcome:'完成'}]});
    expect(c.entries[2].at).toBe(null);
    expect((await get('timeline/chains?scopeId='+otherScope)).statusCode).toBe(404);
    expect((await get('timeline/chains',other)).json().data.chains).toEqual([]);
  }finally{await db.query("DELETE FROM assets WHERE workspace_id=$1 AND id=ANY($2::text[])",[owner,['chain','private','dm']]);}
});
it('运维视图按来源类型和范围查证据，私有概念写入隔离，关键标记兼容旧列', async () => {
  const docs = await get('documents?membership=unassigned');
  expect(docs.statusCode).toBe(200);
  expect(docs.json().data.items.map((x: any) => x.id)).toContain('orphan');
  expect((await get('nodes/held/evidence?kind=document')).statusCode).toBe(404);
  expect((await get('nodes/same/evidence?kind=document&scopeId=' + otherScope)).statusCode).toBe(404);
  await fixture.pool.query('ALTER TABLE assets ADD COLUMN IF NOT EXISTS content text');
  await fixture.pool.query(
    "UPDATE assets SET content='原文片段',is_pinned=true,metadata=metadata||$2 WHERE workspace_id=$1 AND id='same'",
    [
      owner,
      JSON.stringify({
        documentL1: {
          points: [
            { unit: 'paragraph', index: 1, text: '原文片段' },
            { unit: 'paragraph', index: 2, text: '失效引文' },
          ],
        },
      }),
    ],
  );
  const doc = (await get('nodes/same/evidence?kind=document')).json().data;
  expect(doc.points.map((p: any) => p.text)).toEqual(['原文片段']);
  // v_mn_meeting.id 在生产库是 varchar（assets.id 遗留），而 v_question_ledger.first/last_meeting 是 uuid：
  // 回归 varchar=uuid（42883）——上次 meeting_question 证据详情 500 的根因。
  const [firstMtg, lastMtg] = [randomUUID(), randomUUID()];
  await fixture.pool.query(
    "INSERT INTO v_mn_meeting VALUES ($1,$2,'试点周会一','2026-01-05T00:00:00Z'),($1,$3,'试点周会二','2026-01-12T00:00:00Z')",
    [owner, firstMtg, lastMtg],
  );
  await fixture.pool.query("INSERT INTO assets(workspace_id,id,confidentiality) VALUES ($1,$2,'internal'),($1,$3,'internal')",
    [owner, firstMtg, lastMtg]);
  await fixture.pool.query("UPDATE v_question_ledger SET first_meeting=$2,last_meeting=$3 WHERE workspace_id=$1 AND id='same'", [
    owner,
    firstMtg,
    lastMtg,
  ]);
  const questionRes = await get('nodes/same/evidence?kind=meeting_question');
  expect(questionRes.statusCode, questionRes.body).toBe(200);
  const question = questionRes.json();
  expect(question.data.node.title).toContain('班次');
  expect(question.data.upstream).toEqual([
    { id: firstMtg, label: '试点周会一' },
    { id: lastMtg, label: '试点周会二' },
  ]);
  const catalog = (await get('concepts')).json();
  expect(catalog.rules.some((r: any) => r.topicId === topicId)).toBe(true);
  expect((await get('concepts', other)).json().rules).toEqual([]);
  expect((await get('runs?workspaceId=' + other)).statusCode).toBe(403);
  testingWrite = true;
  const edit = (url: string, payload: object, method: 'PATCH' | 'POST' = 'PATCH', token = owner) =>
    app.inject({
      method,
      url: '/api/v1/knowledge/' + url + '?workspaceId=' + token,
      payload,
      headers: { authorization: 'Bearer ' + token },
    });
  try {
    expect((await edit('documents/same/pin', { pinned: false })).json()).toMatchObject({ pinned: false });
    expect((await edit('documents/held/pin', { pinned: true })).statusCode).toBe(404);
    const added = (await edit('concepts', { kind: 'axis', axis: 'projects', name: '试运行' }, 'POST')).json();
    expect(added.id).toBeTruthy();
    expect((await edit('concepts/' + added.id, { name: '覆盖' }, 'PATCH', other)).statusCode).toBe(404);
    for (const active of [true, false]) {
      expect((await edit('concepts/' + topicId + '/mounts', { nodeId: added.id, active })).statusCode).toBe(
        200,
      );
      expect(
        (await get('concepts'))
          .json()
          .mounts.some((m: any) => m.topic_id === topicId && m.node_id === added.id),
      ).toBe(active);
    }
  } finally {
    testingWrite = false;
  }
});

it('跨页全量复核会校验人工先例、密级、旧预演并回读归属，隔离其他工作区', async () => {
  const db = fixture.pool;
  await db.query('ALTER TABLE assets ADD COLUMN IF NOT EXISTS content text');
  await db.query(readFileSync('src/modules/content-library/migrations/026-storyline-editorial.sql', 'utf8'));
  await db.query(
    'CREATE TABLE IF NOT EXISTS content_archive_imports(workspace_id uuid,asset_id text,metadata jsonb)',
  );
  for (const id of ['base-a', 'base-b', 'pending', 'protected', 'skip']) {
    await db.query(
      `INSERT INTO assets(workspace_id,id,title,content,metadata,confidentiality) VALUES ($1,$2,'星图运行月报 2026-08','根据星图运行月报的运行结果进行了优化。',$3,'public')`,
      [owner, id, { archive: { category: id === 'skip' ? 'artifact' : null } }],
    );
    await db.query("INSERT INTO content_document_candidates VALUES ($1,$2,'cited')", [owner, id]);
    await db.query('INSERT INTO content_archive_imports VALUES ($1,$2,$3)', [
      owner,
      id,
      { path: (id === 'protected' ? '_sensitive_/' : '') + 'projects/星图/' + id + '.md' },
    ]);
  }
  await db.query(
    `INSERT INTO content_storyline_member_decisions(workspace_id,scope_id,line_key,source_kind,source_id,included)
    VALUES ($1,NULL,$2,'document','base-a',true),($1,NULL,$2,'document','base-b',true)`,
    [owner, route],
  );
  const page = 'documents/ownership-review';
  const preview = async () => {
    const r = await get(page);
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data;
  };
  const write = async (fingerprint: string) => {
    testingWrite = true;
    try {
      return await app.inject({
        method: 'POST',
        url: '/api/v1/knowledge/' + page + '?workspaceId=' + owner,
        headers: { authorization: 'Bearer ' + owner },
        payload: { fingerprint },
      });
    } finally {
      testingWrite = false;
    }
  };
  const initial = await preview();
  expect(initial.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'pending', lineKey: route, examples: ['base-a', 'base-b'] }),
      expect.objectContaining({ id: 'protected', status: 'clearance' }),
    ]),
  );
  expect(initial.items.some((i: any) => i.id === 'skip')).toBe(false);
  expect((await get(page + '?workspaceId=' + owner, other)).statusCode).toBe(403);
  expect((await get(page + '?scopeId=' + otherScope)).statusCode).toBe(404);
  expect((await get(page, other)).json().data.items).toEqual([]);
  await db.query("UPDATE assets SET content='CONFIDENTIAL STRATEGY' WHERE workspace_id=$1 AND id='pending'", [
    owner,
  ]);
  expect((await write(initial.fingerprint)).statusCode).toBe(409);
  expect((await preview()).items.find((i: any) => i.id === 'pending').status).toBe('clearance');
  await db.query("UPDATE assets SET content='本期星图运行月报涉及进度。' WHERE workspace_id=$1 AND id='pending'", [
    owner,
  ]);
  const fresh = await preview(),
    applied = await write(fresh.fingerprint);
  expect(applied.statusCode, applied.body).toBe(200);
  expect(applied.json().data).toEqual({ applied: 1, remaining: fresh.items.length - 1 });
  expect((await write(fresh.fingerprint)).statusCode).toBe(409);
  expect((await preview()).items.some((i: any) => i.id === 'pending')).toBe(false);
  expect(
    (await get('documents?membership=assigned')).json().data.items.find((i: any) => i.id === 'pending').lineKeys,
  ).toEqual([route]);
});
