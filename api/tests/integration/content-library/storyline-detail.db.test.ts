import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { beforeAll, afterAll, expect, it, vi } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { createEntry } from '../../../src/kernel/registry/index.js';
import { routeKey } from '../../../src/modules/content-library/storylines/ruleRouting.js';
import { knowledgeViewRoutes } from '../../../src/modules/content-library/routes/views.js';
const ws = randomUUID(),
  other = randomUUID(),
  scope = randomUUID(),
  foreignScope = randomUUID(),
  key = routeKey('test-delivery');
let fixture: Awaited<ReturnType<typeof routingTestDatabase>>;
const app = Fastify();
const completeWithSystem = vi.fn(async (_system: string, _prompt: string) =>
  JSON.stringify({ judgment: { text: '需要补齐回执', refs: [1] }, conclusion: null, goal: null }),
);
vi.mock('../../../src/db/connection.js', async (original) => ({
  ...(await original<object>()),
  getClient: () => fixture.pool.connect(),
}));
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (req: any) => {
    req.auth = { workspace: { id: ws }, user: { id: 'user' } };
  },
}));
vi.mock('../../../src/kernel/workspace/index.js', async (original) => ({
  ...(await original<object>()),
  withWorkspaceTx: async (id: string, fn: Function) => {
    const db = await fixture.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL app.workspace_id='" + id + "'");
      const r = await fn(db);
      await db.query('COMMIT');
      return r;
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    } finally {
      db.release();
    }
  },
}));
const params = '?workspaceId=' + ws + '&scopeId=' + scope;
const get = (path: string, query = params) =>
  app.inject({ method: 'GET', url: '/api/v1/knowledge/' + path + query });
const patch = (path: string, payload: object, query = params) =>
  app.inject({ method: 'PATCH', url: '/api/v1/knowledge/storylines/' + key + '/' + path + query, payload });
const detail = async (query = params) => {
  const r = await get('storylines/' + key + '/detail', query);
  expect(r.statusCode, r.body).toBe(200);
  return r.json().data;
};
beforeAll(async () => {
  fixture = await routingTestDatabase([ws, other]);
  const db = fixture.pool;
  await db.query(`CREATE TABLE mn_scopes(id uuid PRIMARY KEY,workspace_id uuid,name text DEFAULT '测试项目',kind text DEFAULT 'project');
    ALTER TABLE assets ADD COLUMN updated_at timestamptz, ADD COLUMN created_at timestamptz, ADD COLUMN content text;
    ALTER TABLE v_question_ledger ADD COLUMN source text,ADD COLUMN updated_at timestamptz,ADD COLUMN created_at timestamptz,ADD COLUMN display_state text,ADD COLUMN proposed_relation_count integer,ADD COLUMN owner_name text,ADD COLUMN status text,ADD COLUMN category text`);
  await db.query('INSERT INTO mn_scopes VALUES ($1,$2),($3,$4)', [scope, ws, foreignScope, other]);
  await db.query("UPDATE workspaces SET slug='detail' WHERE id=$1", [ws]);
  const s = await createEntry(db, ws, { name: '团队', kind: 'entity', role: 'subject', state: 'confirmed' });
  const t = await createEntry(db, ws, { name: '交付', kind: 'topic', state: 'confirmed' });
  await db.query("INSERT INTO content_dashboard_config VALUES ($1,'route','test-delivery',$2,$3,$4)", [
    ws,
    { goal: '原建议', signal: 'high', matchAny: ['交付'], subjectsAny: ['团队'] },
    t.id,
    s.id,
  ]);
  await db.query("INSERT INTO content_dashboard_config VALUES ($1,'route','test-peer',$2,$3,$4)", [
    ws,
    { signal: 'low', matchAny: ['交付甲'], subjectsAny: ['团队'] },
    t.id,
    s.id,
  ]);
  const enrichment = {
    fiveW2H: { who: '甲组', what: '验证' },
    consensusMap: { consensus: ['同意上线'], divergence: ['日期有分歧'], tensions: ['时限'] },
    factCheck: { claims: [{ claim: '已签收', status: 'unverified', evidence: '待查回执' }] },
  };
  for (const [id, title, security, date] of [
    ['same', '团队交付甲', 'public', '2026-01-01'],
    ['d2', '团队交付乙', 'public', '2026-02-01'],
    ['extra', '独立来源', 'public', null],
    ['held', '受限证据', 'secret', null],
  ]) {
    await db.query(
      "INSERT INTO assets(workspace_id,id,title,source_kind,confidentiality,metadata) VALUES ($1,$2,$3,'document',$4,$5)",
      [ws, id, title, security, { scopeId: scope, archive: { documentDate: date, enrichment } }],
    );
    await db.query("INSERT INTO content_document_candidates VALUES ($1,$2,'cited')", [ws, id]);
  }
  await db.query(
    "INSERT INTO v_question_ledger(workspace_id,id,text,scope_ids) VALUES ($1,'same','待归属问题',ARRAY[$2]::uuid[])",
    [ws, scope],
  );
  await db.query(
    "UPDATE assets SET content='原单验收', metadata=metadata || $1::jsonb WHERE workspace_id=$2 AND id='same'",
    [
      {
        documentL1: {
          points: [
            { unit: 'page', index: 2, text: '原单验收' },
            { unit: 'page', index: 3, text: '未出现的话' },
          ],
        },
      },
      ws,
    ],
  );
  await app.register(knowledgeViewRoutes, {
    prefix: '/api/v1/knowledge',
    llm: { complete: vi.fn(), completeWithSystem },
  });
});
afterAll(async () => {
  await app.close();
  await fixture?.close();
});
it('综述复用历史文档、会议问题与公开讨论，排除私聊', async () => {
  const db = fixture.pool;
  const path = 'storylines/' + key + '/summary';
  await db.query("UPDATE assets SET source_kind=NULL WHERE workspace_id=$1 AND id='same'", [ws]);
  try {
    const legacy = (await get(path, params + '&source=document')).json().data;
    expect(legacy.sections.facts).toContainEqual(expect.objectContaining({ text: '原单验收' }));
  } finally {
    await db.query("UPDATE assets SET source_kind='document' WHERE workspace_id=$1 AND id='same'", [ws]);
  }
  await db.query(
    "INSERT INTO v_question_ledger(workspace_id,id,text,scope_ids) VALUES ($1,'team-q','团队交付何时完成',ARRAY[$2]::uuid[])",
    [ws, scope],
  );
  for (const [id, isDM] of [
    ['public-disc', false],
    ['dm-disc', true],
  ] as const)
    await db.query(
      "INSERT INTO assets(workspace_id,id,title,source_kind,confidentiality,metadata) VALUES ($1,$2,'团队交付讨论','discussion','public',$3)",
      [ws, id, { discussion: { scopeId: scope, isDM, summary: id, subjects: ['团队'] } }],
    );
  try {
    const mixed = (await get(path)).json().data.sections;
    expect(mixed.judgments).toContainEqual(
      expect.objectContaining({ text: 'public-disc', source: expect.objectContaining({ kind: 'discussion' }) }),
    );
    expect(JSON.stringify(mixed)).not.toContain('dm-disc');
    expect(mixed.checks).toContainEqual(
      expect.objectContaining({ text: '团队交付何时完成', label: '待解会议问题' }),
    );
    expect((await get(path, params + '&source=meeting_question')).json().data.sections.facts).toEqual([]);
  } finally {
    await db.query("DELETE FROM assets WHERE workspace_id=$1 AND id IN ('public-disc','dm-disc')", [ws]);
    await db.query("DELETE FROM v_question_ledger WHERE workspace_id=$1 AND id='team-q'", [ws]);
  }
});
it('综述在旧库复用来源，随后仅按需综合，保留已确认目标并拦住失效证据', async () => {
  const db = fixture.pool;
  const path = 'storylines/' + key + '/summary';
  const generate = (query = params) => app.inject({ method: 'POST', url: '/api/v1/knowledge/' + path + query });
  const initial = await get(path);
  expect(initial.statusCode, initial.body).toBe(200);
  const data = initial.json().data;
  expect(data.status).toBe('evidence');
  expect(data.sections.facts).toContainEqual(expect.objectContaining({ text: '原单验收', label: '第 2 页' }));
  expect(data.sections.checks).toContainEqual(
    expect.objectContaining({ text: '已签收', label: 'unverified', detail: '待查回执' }),
  );
  expect(initial.body).not.toContain('未出现的话');
  expect((await generate()).json().data.status).toBe('disabled');
  expect(completeWithSystem).not.toHaveBeenCalled();
  expect((await generate(params.replace(ws, other))).statusCode).toBe(403);
  expect((await generate(params.replace(scope, foreignScope))).statusCode).toBe(404);
  expect((await generate('?scopeId=' + scope)).statusCode).toBe(400);
  await db.query(readFileSync('src/modules/content-library/migrations/023-model-jobs.sql', 'utf8'));
  await db.query(readFileSync('src/modules/content-library/migrations/026-storyline-editorial.sql', 'utf8'));
  try {
    expect((await patch('goal', { text: '人工保留', revision: 0 })).statusCode).toBe(200);
    await db.query('UPDATE workspaces SET settings=$2 WHERE id=$1', [
      ws,
      { contentLibraryModelJobs: { summary: { enabled: true, dailyLimit: 5 } } },
    ]);
    completeWithSystem.mockResolvedValueOnce(
      JSON.stringify({
        goal: { text: '覆盖人工目标', refs: [1] },
        judgment: { text: '伪造证据', refs: [99999] },
        conclusion: null,
      }),
    );
    expect((await generate()).json().data.status).toBe('failed');
    completeWithSystem.mockImplementationOnce(async (_system, prompt) => {
      const { evidence } = JSON.parse(prompt);
      const ref = (s: string) => evidence.find((e: any) => e.section === s).ref;
      return JSON.stringify({
        judgment: { text: '需要补齐回执', refs: [ref('checks')] },
        conclusion: null,
        goal: { text: '模型新目标', refs: [ref('facts')] },
        highlights: { facts: [ref('facts')], fiveW2H: [ref('fiveW2H')], checks: [ref('checks')] },
      });
    });
    const first = (await generate()).json().data;
    expect(first.status).toBe('generated');
    expect(first.goal).toMatchObject({ text: '人工保留', confirmed: true, revision: 1 });
    expect(first.synthesis.judgment.text).toBe('需要补齐回执');
    expect(first.synthesis.goal).toBeNull();
    expect(first.synthesis.highlights.checks[0]).toMatchObject({ text: '已签收', label: 'unverified' });
    expect(first.synthesis.highlights.facts[0].text).toBe('原单验收');
    expect((await get(path)).json().data.status).toBe('cached');
    expect((await generate()).json().data.status).toBe('cached');
    expect(completeWithSystem).toHaveBeenCalledTimes(2);
    await patch('goal', { text: '新目标', revision: 1 });
    expect((await get(path)).json().data.status).toBe('evidence');
    completeWithSystem.mockImplementationOnce(async () => {
      await db.query("UPDATE assets SET confidentiality='internal' WHERE workspace_id=$1 AND id='same'", [ws]);
      return JSON.stringify({ judgment: { text: '过期判断', refs: [1] }, goal: null, conclusion: null });
    });
    const changed = await generate();
    expect(changed.json().data.status).toBe('changed');
    expect(changed.body).not.toContain('原单验收');
    expect(changed.body).not.toContain('过期判断');
    expect((await detail()).goal.text).toBe('新目标');
  } finally {
    await db.query("UPDATE assets SET confidentiality='public' WHERE workspace_id=$1 AND id='same'", [ws]);
    await db.query('DROP TABLE content_storyline_member_decisions, content_storyline_confirmed_goals');
  }
});
it('旧库可读八个详情的数据、保留来源和无日期节点，时间流在分页前排序', async () => {
  const d = await detail();
  expect(d.goal).toMatchObject({ text: '原建议', confirmed: false, revision: 0 });
  expect(d.editable).toBe(false);
  expect(d.members.map((m: any) => m.title)).toContain('团队交付甲');
  expect(d.documents.map((m: any) => m.id).sort()).toEqual(['d2', 'same']);
  expect(d.analysis.find((m: any) => m.id === 'same')).toMatchObject({
    fiveW2H: { who: '甲组' },
    consensus: ['同意上线'],
    divergence: ['日期有分歧'],
    claims: [{ claim: '已签收', status: 'unverified', evidence: '待查回执' }],
  });
  expect(d.causality.edges[0].basis).toBe('temporal');
  expect(d.relatedLines).toContainEqual(expect.objectContaining({ key: routeKey('test-peer'), shared: 1 }));
  const page = (await get('storylines/stream', params + '&limit=1')).json().data;
  expect(page.items[0].id).toBe('d2');
  expect(page.total).toBe(4);
  expect((await patch('goal', { text: '目标', revision: 0 })).statusCode).toBe(409);
  expect((await get('storylines/' + key + '/detail', params.replace(ws, other))).statusCode).toBe(403);
});
it('目标确认与成员决定按范围持久化，可逆地更改展示，重建不改目标或原始成员', async () => {
  const db = fixture.pool;
  const ddl = readFileSync('src/modules/content-library/migrations/026-storyline-editorial.sql', 'utf8');
  await db.query(ddl);
  await db.query(ddl);
  expect((await db.query('SELECT id FROM content_storylines')).rows).toEqual([]);
  const decide = (kind: string, id: string, included: boolean) => patch('members', { kind, id, included });
  expect((await decide('document', 'extra', true)).statusCode).toBe(200);
  for (let pass = 0; pass < 2; pass++)
    expect((await patch('goal', { text: '人工验收目标', revision: 0 })).statusCode).toBe(200);
  expect((await patch('goal', { text: '过期客户端', revision: 0 })).statusCode).toBe(409);
  await fixture.runCli('detail', '--scope', scope, '--apply', '--full');
  const original = async () =>
    (await db.query('SELECT id,storyline_id,source_kind,source_id FROM content_storyline_members ORDER BY id'))
      .rows;
  const rows = await original();
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.some((row) => row.source_id === 'extra')).toBe(false);
  expect((await decide('document', 'held', true)).statusCode).toBe(404);
  expect(
    (await patch('goal', { text: '外域', revision: 0 }, params.replace(scope, foreignScope))).statusCode,
  ).toBe(404);
  for (let pass = 0; pass < 2; pass++) expect((await decide('document', 'same', false)).statusCode).toBe(200);
  expect((await decide('meeting_question', 'same', true)).statusCode).toBe(200);
  expect((await decide('document', 'extra', true)).statusCode).toBe(200);
  await db.query(
    "UPDATE content_dashboard_config SET data=jsonb_set(data,'{goal}',to_jsonb('新建议'::text)) WHERE workspace_id=$1 AND kind='route'",
    [ws],
  );
  await fixture.runCli('detail', '--scope', scope, '--apply', '--full');
  expect(await original()).toEqual(rows);
  const d = await detail();
  expect(d.goal).toMatchObject({ text: '人工验收目标', confirmed: true, revision: 1 });
  expect(d.members.map((m: any) => m.kind + '/' + m.id).sort()).toEqual([
    'document/d2',
    'document/extra',
    'meeting_question/same',
  ]);
  expect(d.analysis.map((m: any) => m.id)).not.toContain('same');
  expect((await detail(params + '&source=meeting_question')).members).toHaveLength(1);
  expect((await detail('?workspaceId=' + ws)).goal).toMatchObject({ text: '新建议', confirmed: false });
  expect((await decide('document', 'same', true)).statusCode).toBe(200);
  expect((await detail()).members).toHaveLength(4);
  for (const id of ['same', 'd2', 'extra']) expect((await decide('document', id, false)).statusCode).toBe(200);
  const empty = await detail(params + '&source=document');
  expect(empty.members).toEqual([]);
  expect(empty.goal.text).toBe('人工验收目标');
  const peer = (
    await get('storylines/' + routeKey('test-peer') + '/detail', params + '&source=document')
  ).json().data;
  expect(peer.members.map((m: any) => m.id)).toEqual(['same']);
  expect(await original()).toEqual(rows);
});

it('同一修订的并发确认只接受一个新目标', async () => {
  const ddl = readFileSync('src/modules/content-library/migrations/026-storyline-editorial.sql', 'utf8');
  await fixture.pool.query(ddl);
  const global = '?workspaceId=' + ws;
  const results = await Promise.all(
    ['甲目标', '乙目标'].map((text) => patch('goal', { text, revision: 0 }, global)),
  );
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  const winner = results.find((r) => r.statusCode === 200)!.json();
  expect((await detail(global)).goal).toMatchObject({ text: winner.text, revision: 1, confirmed: true });
});

it('两张编辑表拒绝跨范围引用，并用普通角色验证工作区读写隔离', async () => {
  const db = await fixture.pool.connect();
  const role = 'editorial_test_' + randomUUID().replaceAll('-', '');
  try {
    await db.query('BEGIN');
    await db.query(readFileSync('src/modules/content-library/migrations/026-storyline-editorial.sql', 'utf8'));
    const tables = ['content_storyline_confirmed_goals', 'content_storyline_member_decisions'];
    const inserts = [
      "INSERT INTO content_storyline_confirmed_goals (workspace_id,scope_id,line_key,goal,revision,confirmed_by) VALUES ($1,$2,'rls','测试',1,'reader')",
      "INSERT INTO content_storyline_member_decisions (workspace_id,scope_id,line_key,source_kind,source_id,included) VALUES ($1,$2,'rls','document','id',false)",
    ];
    async function rejects(sql: string, params: unknown[], code: string) {
      await db.query('SAVEPOINT expected_failure');
      await expect(db.query(sql, params)).rejects.toMatchObject({ code });
      await db.query('ROLLBACK TO SAVEPOINT expected_failure');
    }
    for (const sql of inserts) {
      for (const id of [ws, other]) await db.query(sql, [id, null]);
      await rejects(sql, [ws, null], '23505');
      await rejects(sql, [ws, foreignScope], '23514');
    }
    await db.query('CREATE ROLE ' + role + ' NOLOGIN NOSUPERUSER NOBYPASSRLS');
    await db.query('GRANT USAGE ON SCHEMA ' + fixture.schema + ' TO ' + role);
    await db.query('GRANT SELECT,INSERT,UPDATE ON ' + tables.join(',') + ' TO ' + role);
    await db.query('GRANT SELECT,UPDATE ON mn_scopes TO ' + role);
    await db.query('SET LOCAL ROLE ' + role);
    for (const active of [ws, other, '']) {
      await db.query("SELECT set_config('app.workspace_id',$1,true)", [active]);
      for (const table of tables) {
        expect((await db.query('SELECT workspace_id FROM ' + table + " WHERE line_key='rls'")).rows).toEqual(
          active ? [{ workspace_id: active }] : [],
        );
      }
    }
    await db.query("SELECT set_config('app.workspace_id',$1,true)", [ws]);
    for (const [i, table] of tables.entries()) {
      expect(
        (await db.query('UPDATE ' + table + " SET line_key='blocked' WHERE workspace_id=$1", [other])).rowCount,
      ).toBe(0);
      await rejects(inserts[i].replace("'rls'", "'new'"), [other, null], '42501');
      await db.query(inserts[i].replace("'rls'", "'new'"), [ws, null]);
      await db.query(inserts[i], [ws, scope]);
      await rejects(inserts[i], [ws, foreignScope], '23514');
    }
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
});

it('阶段命名：确定性草稿随详情返回，模型命名走缓存与限额，阶段全覆盖校验失败不落缓存', async () => {
  const db = fixture.pool;
  const stages = (method: 'GET' | 'POST', query = params) =>
    app.inject({ method, url: '/api/v1/knowledge/storylines/' + key + '/stages' + query });
  // 前面用例把带日期的文档成员移出了本线；成员决定是持久的，这里自含地恢复两个阶段。
  for (const id of ['same', 'd2'])
    expect((await patch('members', { kind: 'document', id, included: true })).statusCode).toBe(200);
  const draft = (await stages('GET')).json().data;
  expect(draft.status).toBe('evidence');
  expect(draft.steps.map((s: { name: string }) => s.name)).toEqual(['团队交付甲', '团队交付乙']);
  for (const step of draft.steps) {
    expect(step.name).toBeTruthy();
    expect(step.summary).toContain('；');
    expect(step.model).toBe(false);
  }
  expect(draft.steps[0].summary).toContain('隔 31 天进入下一阶段');
  expect(draft.steps.at(-1).summary).toContain('本线最后一阶段');

  // 未开启模型任务时 POST 只回草稿（spy 跨用例累计，用相对计数）
  const callsBefore = completeWithSystem.mock.calls.length;
  await db.query('UPDATE workspaces SET settings=$2 WHERE id=$1', [ws, {}]);
  expect((await stages('POST')).json().data.status).toBe('disabled');
  expect(completeWithSystem.mock.calls.length).toBe(callsBefore);

  await db.query(readFileSync('src/modules/content-library/migrations/023-model-jobs.sql', 'utf8'));
  await db.query('UPDATE workspaces SET settings=$2 WHERE id=$1', [
    ws,
    { contentLibraryModelJobs: { summary: { enabled: true, dailyLimit: 50 } } },
  ]);
  // 模型输出缺阶段 → 校验失败，状态 failed，不落缓存
  completeWithSystem.mockImplementationOnce(async () => JSON.stringify({ stages: [] }));
  expect((await stages('POST')).json().data.status).toBe('failed');
  // 合法输出覆盖全部阶段
  completeWithSystem.mockImplementationOnce(async (_system, prompt) => {
    const { steps } = JSON.parse(prompt);
    expect(steps[0].draft.name).toBeTruthy();
    expect(steps[0].members[0].title).toBeTruthy();
    return JSON.stringify({
      stages: steps.map((s: any, i: number) => ({ index: s.index, name: `阶段${i + 1}·模型`, summary: `模型总结${i + 1}` })),
    });
  });
  const generated = (await stages('POST')).json().data;
  // failed 1 次 + generated 1 次，disabled 不调用
  expect(completeWithSystem.mock.calls.length).toBe(callsBefore + 2);
  expect(generated.status).toBe('generated');
  expect(generated.steps.map((s: any) => [s.name, s.model])).toEqual(
    generated.steps.map((_: any, i: number) => [`阶段${i + 1}·模型`, true]),
  );
  expect(generated.steps.at(-1).summary).toBe(`模型总结${generated.steps.length}`);
  expect((await stages('GET')).json().data.status).toBe('cached');
  expect((await stages('GET')).json().data.steps[0].name).toBe('阶段1·模型');
  expect((await stages('POST')).json().data.status).toBe('cached');
  expect(completeWithSystem.mock.calls.length).toBe(callsBefore + 2);
  expect((await stages('GET', params.replace(ws, other))).statusCode).toBe(403);
});
