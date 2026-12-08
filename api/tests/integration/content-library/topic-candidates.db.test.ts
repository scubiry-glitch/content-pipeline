import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { createEntry, addAlias, mergeEntries, undoMerge } from '../../../src/kernel/registry/index.js';
import { knowledgeRoutes } from '../../../src/modules/content-library/routes/knowledge.js';
import { readDiagnosedAggregation } from '../../../src/modules/content-library/storylines/diagnosticRepository.js';
import {
  runDailyTopicCandidates,
  runScopeTopicCandidates,
} from '../../../src/modules/content-library/topics/candidates.js';

const [ws, other, scope, second, foreign, first, again, resolved, old, alien] = Array.from({ length: 10 }, () =>
  randomUUID(),
);
let fixture: Awaited<ReturnType<typeof routingTestDatabase>>, axis: string, known: string;
const app = Fastify(),
  model = vi.fn(async (_s: string, prompt: string) => {
    const p = JSON.parse(prompt);
    return JSON.stringify({
      topics: [{ name: '回款核对', questionIds: p.questions.map((q: any) => q.id), axisIds: [axis] }],
    });
  });
const provider = { complete: vi.fn(), completeWithSystem: model };
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (req: any) => {
    req.auth = { workspace: { id: ws }, user: { id: 'reviewer' } };
  },
}));
vi.mock('../../../src/db/connection.js', async (orig) => ({
  ...(await orig<object>()),
  getClient: () => fixture.pool.connect(),
}));
vi.mock('../../../src/kernel/workspace/index.js', async (orig) => ({
  ...(await orig<object>()),
  withWorkspaceTx: async (id: string, work: Function) => {
    const c = await fixture.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.workspace_id',$1,true)", [id]);
      const r = await work(c);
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
const api = (method: 'GET' | 'POST' | 'PATCH', suffix: string, s = scope, body?: object) =>
  app.inject({
    method,
    url: '/topic-candidates' + suffix + '?workspaceId=' + ws + '&scopeId=' + s,
    payload: body,
  });
const decide = (id: string, q: string[], state: string, s = scope) =>
  api('PATCH', '/' + id, s, { questionIds: q, state });
const settings = (scopes: string[], cap = 10) => ({
  contentLibraryModelJobs: {
    topic_candidates: { enabled: true, dailyLimit: 30, scopeIds: scopes, candidateLimit: cap },
  },
});
const migration = (name: string) => readFileSync('src/modules/content-library/migrations/' + name, 'utf8');
beforeAll(async () => {
  fixture = await routingTestDatabase([ws, other]);
  const db = fixture.pool;
  await db.query(
    'CREATE TABLE mn_scope_members(scope_id uuid,meeting_id uuid); CREATE TABLE mn_open_questions(id uuid PRIMARY KEY); CREATE TABLE mn_scopes(id uuid PRIMARY KEY,workspace_id uuid,name text); ALTER TABLE v_mn_meeting ALTER COLUMN id TYPE text USING id::text; ALTER TABLE v_question_ledger ALTER COLUMN id TYPE uuid USING id::uuid; ALTER TABLE v_question_ledger ADD COLUMN updated_at timestamptz, ADD COLUMN created_at timestamptz, ADD COLUMN status text, ADD COLUMN times_raised integer, ADD COLUMN last_meeting uuid; CREATE TABLE mn_relations(workspace_id uuid,dst_type text,dst_id uuid,rel text,status text,updated_at timestamptz)',
  );
  await db.query('INSERT INTO mn_open_questions SELECT unnest($1::uuid[])', [
    [first, again, resolved, old, alien],
  ]);
  for (const file of [
    '023-model-jobs.sql',
    '026-storyline-editorial.sql',
    '030-question-topic-assignments.sql',
    '030-question-topic-assignments.sql',
  ])
    await db.query(migration(file));
  for (const [s, w] of [
    [scope, ws],
    [second, ws],
    [foreign, other],
  ])
    await db.query('INSERT INTO mn_scopes VALUES ($1,$2,$3)', [s, w, '试点']);
  axis = (await createEntry(db, ws, { name: '财务项目', kind: 'axis', axis: 'projects', state: 'confirmed' }))
    .id;
  known = (await createEntry(db, ws, { name: '授信审批', kind: 'topic', role: 'issue', state: 'confirmed' }))
    .id;
  await addAlias(db, ws, known, '额度核准');
  for (const [id, w, scopes, title, newborn, changed] of [
    [first, ws, [scope, second], '首笔回款如何对账', true, true],
    [again, ws, [scope, second], '季度结算如何核实', false, true],
    [resolved, ws, [scope], '额度核准怎样安排', false, false],
    [old, ws, [scope], '过期问题', false, true],
    [alien, other, [foreign], '外区问题', true, true],
  ] as const)
    await db.query(
      `INSERT INTO v_question_ledger(workspace_id,id,text,first_meeting,last_meeting,scope_ids,created_at,updated_at,status,times_raised)
 VALUES($1,$2,$3,gen_random_uuid(),gen_random_uuid(),$4,now()-CASE WHEN $5 THEN interval '0' ELSE interval '4 days' END, now()-CASE WHEN $6 THEN interval '0' ELSE interval '4 days' END,'open',2)`,
      [w, id, title, scopes, newborn, changed],
    );
  await db.query("INSERT INTO mn_relations VALUES($1,'mn.question',$2,'resolves','active',now())", [
    ws,
    resolved,
  ]);
  await db.query(
    "INSERT INTO v_mn_meeting SELECT workspace_id,last_meeting::text,'再次提及的问题',now() FROM v_question_ledger WHERE id=$1",
    [again],
  );
  await db.query('INSERT INTO mn_scope_members SELECT $1,first_meeting FROM v_question_ledger WHERE id=$2', [
    scope,
    first,
  ]);
  for (const id of [first, again])
    await db.query(
      `WITH l AS (INSERT INTO content_storylines(workspace_id,scope_id,topic_key,label) VALUES($1,$2,'agg:'||$3,'历史问题') RETURNING id)
 INSERT INTO content_storyline_members(workspace_id,storyline_id,ordinal,source_kind,source_id,role,event) SELECT $1,id,0,'meeting_question',$3,'raised','{}' FROM l`,
      [ws, scope, id],
    );
  await app.register(knowledgeRoutes, { llm: provider });
});
afterAll(async () => {
  await app.close();
  await fixture?.close();
});
it('日规则后处理新增、再提和决议；按范围复核，保留原始成员，重放零调用', async () => {
  const db = fixture.pool,
    view = () => readDiagnosedAggregation(db, ws, scope);
  const before = await view();
  expect(before.diagnostics.qc).toMatchObject({ total: 2, singletons: 2, singletonRatio: 1 });
  expect((await api('POST', '/run')).json().status).toBe('disabled');
  expect(model).not.toHaveBeenCalled();
  await db.query('UPDATE workspaces SET settings=$2 WHERE id=$1', [ws, settings([scope, second])]);
  const runs = await runDailyTopicCandidates(db, provider);
  expect(runs.calls).toBe(2);
  const workspaceQueue = await app.inject({ method: 'GET', url: '/topic-candidates?workspaceId=' + ws });
  expect(new Set(workspaceQueue.json().items.map((r: any) => r.scopeId))).toEqual(new Set([scope, second]));
  expect((await app.inject({ method: 'GET', url: '/topic-candidates?workspaceId=' + other })).statusCode).toBe(
    403,
  );
  const firstMeeting = (await db.query('SELECT first_meeting FROM v_question_ledger WHERE id=$1', [first]))
    .rows[0].first_meeting;
  for (const [, prompt] of model.mock.calls) {
    const input = JSON.parse(prompt);
    expect(input.questions.find((q: any) => q.id === first).meetingId).toBe(
      input.scopeId === scope ? firstMeeting : null,
    );
  }
  const pending = (await api('GET', '')).json().items;
  const proposal = pending.find((p: any) => p.name === '回款核对');
  expect(proposal.questions.map((q: any) => q.id).sort()).toEqual([first, again].sort());
  expect(proposal.axes[0]).toMatchObject({ id: axis, axis: 'projects' });
  expect(pending.find((p: any) => p.topicId === known).questions[0].id).toBe(resolved);
  for (const [, p] of model.mock.calls) {
    expect(p).not.toContain(alien);
    expect(p).not.toContain(old);
    expect(p).not.toContain(resolved);
  }
  expect((await decide(proposal.topicId, [first, alien], 'confirmed')).statusCode).toBe(404);
  expect(
    (await db.query("SELECT count(*)::int n FROM content_question_topics WHERE state='confirmed'")).rows[0].n,
  ).toBe(0);
  expect((await decide(proposal.topicId, [first, again], 'confirmed')).statusCode).toBe(200);
  expect((await decide(proposal.topicId, [first], 'rejected', second)).statusCode).toBe(200);
  const after = await view();
  expect(after.diagnostics.qc).toMatchObject({ total: 1, singletons: 0, singletonRatio: 0 });
  const line = after.view.lines.find((l) => l.topicId === proposal.topicId)!;
  expect(line.members.map((m) => m.id).sort()).toEqual([first, again].sort());
  expect(line.members.every((m) => m.memberIds.length === 1)).toBe(true);
  expect((await db.query('SELECT count(*)::int AS n FROM content_storyline_members')).rows[0].n).toBe(2);
  expect((await runDailyTopicCandidates(db, provider)).calls).toBe(0);
  expect(
    (
      await db.query('SELECT state FROM content_question_topics WHERE question_id=$1 ORDER BY state', [first])
    ).rows.map((r) => r.state),
  ).toEqual(['confirmed', 'rejected']);
  expect((await api('GET', '', foreign)).statusCode).toBe(404);
  expect((await decide(proposal.topicId, [alien], 'confirmed')).statusCode).toBe(404);
  expect((await api('GET', '', second)).json().items[0].questions.map((q: any) => q.id)).toEqual([again]);
  expect(
    (await readDiagnosedAggregation(db, ws, second)).view.lines.some((l) => l.topicId === proposal.topicId),
  ).toBe(false);
  const target = await createEntry(db, ws, {
    name: '统一回款议题',
    role: 'issue',
    kind: 'topic',
    state: 'confirmed',
  });
  const log = await mergeEntries(db, ws, proposal.topicId, target.id);
  expect((await api('GET', '', second)).json().items[0].name).toBe(target.name);
  expect((await decide(proposal.topicId, [again], 'confirmed', second)).statusCode).toBe(200);
  expect((await view()).view.lines.find((l) => l.topicId === target.id)?.members.length).toBe(2);
  await db.query(
    "INSERT INTO content_storyline_confirmed_goals(workspace_id,scope_id,line_key,goal,revision,confirmed_by) VALUES ($1,$2,$3,'保留单线目标',1,'reviewer')",
    [ws, scope, 'agg:' + first],
  );
  expect((await view()).view.lines.find((l) => l.key === 'agg:' + first)?.members[0].id).toBe(first);
  await undoMerge(db, ws, log.id);
  expect((await view()).view.lines.find((l) => l.topicId === proposal.topicId)?.members.length).toBe(2);
});

it('工作区并发入队最多十个新概念，配额耗尽后可重试且不再付费', async () => {
  const db = fixture.pool;
  const a = randomUUID(),
    b = randomUUID();
  for (const scopeId of [a, b]) {
    await db.query("INSERT INTO mn_scopes VALUES($1,$2,'并发试点')", [scopeId, other]);
    for (let i = 0; i < 7; i++) {
      const id = randomUUID();
      await db.query('INSERT INTO mn_open_questions VALUES($1)', [id]);
      await db.query(
        "INSERT INTO v_question_ledger(workspace_id,id,scope_ids,text,created_at,status) VALUES($1,$2,ARRAY[$3::uuid],$4,now(),'open')",
        [other, id, scopeId, '结算疑问' + i],
      );
    }
  }
  await db.query('UPDATE workspaces SET settings=$2 WHERE id=$1', [other, settings([a, b])]);
  let arrivals = 0,
    release!: () => void;
  const both = new Promise<void>((r) => {
    release = r;
  });
  const complete = vi.fn(async (_system: string, prompt: string) => {
    if (++arrivals === 2) release();
    await both;
    const { questions } = JSON.parse(prompt);
    return JSON.stringify({
      topics: questions.map((q: any) => ({ name: '事项' + q.id, questionIds: [q.id], axisIds: [] })),
    });
  });
  const llm = { complete: vi.fn(), completeWithSystem: complete };
  const runs = await Promise.all([a, b].map((s) => runScopeTopicCandidates(other, s, llm)));
  expect(runs.reduce((n, r) => n + r!.created, 0)).toBe(10);
  expect(complete).toHaveBeenCalledTimes(2);
  expect(
    (
      await db.query(
        "SELECT count(*)::int n FROM kernel_registry_entries WHERE workspace_id=$1 AND state='candidate'",
        [other],
      )
    ).rows[0].n,
  ).toBe(10);
  await Promise.all([a, b].map((s) => runScopeTopicCandidates(other, s, llm)));
  expect(complete).toHaveBeenCalledTimes(2);
  const rows = await db.query(
    'SELECT scope_id,question_id FROM content_question_topics WHERE workspace_id=$1',
    [other],
  );
  expect(new Set(rows.rows.map((r) => r.question_id)).size).toBe(10);
});

it('模拟输出越权会失败，空建议只缓存一次；调用期间移出范围不能落库', async () => {
  const db = fixture.pool,
    s = randomUUID(),
    q = randomUUID();
  await db.query("INSERT INTO mn_scopes VALUES($1,$2,'异步')", [s, ws]);
  await db.query('INSERT INTO mn_open_questions VALUES($1)', [q]);
  await db.query(
    "INSERT INTO v_question_ledger(workspace_id,id,text,scope_ids,created_at,status) VALUES($1,$2,'如何处理尾款',ARRAY[$3::uuid],now(),'open')",
    [ws, q, s],
  );
  await db.query('UPDATE workspaces SET settings=$2 WHERE id=$1', [ws, settings([s])]);
  const complete = vi
    .fn()
    .mockResolvedValueOnce(
      JSON.stringify({ topics: [{ name: '越权建议', questionIds: [alien], axisIds: [] }] }),
    )
    .mockResolvedValueOnce(JSON.stringify({ topics: [] }));
  const llm = { complete: vi.fn(), completeWithSystem: complete };
  expect(await runScopeTopicCandidates(ws, s, llm)).toMatchObject({ status: 'failed', calls: 1 });
  expect(await runScopeTopicCandidates(ws, s, llm)).toMatchObject({
    status: 'generated',
    calls: 1,
    created: 0,
  });
  expect(await runScopeTopicCandidates(ws, s, llm)).toMatchObject({ status: 'cached', calls: 0 });
  await db.query("UPDATE v_question_ledger SET text='如何核实进项' WHERE id=$1", [q]);
  complete.mockImplementationOnce(async () => {
    await db.query("UPDATE v_question_ledger SET scope_ids='{}' WHERE id=$1", [q]);
    return JSON.stringify({ topics: [{ name: '进项核实', questionIds: [q], axisIds: [] }] });
  });
  expect(await runScopeTopicCandidates(ws, s, llm)).toMatchObject({ status: 'changed', created: 0 });
  expect(
    (await db.query('SELECT count(*)::int n FROM content_question_topics WHERE scope_id=$1', [s])).rows[0].n,
  ).toBe(0);
});

it('普通角色强制行级隔离，直接写入检查范围、问题、共享议题与人工审计', async () => {
  const c = await fixture.pool.connect();
  try {
    await c.query('BEGIN');
    const role = 'r2_' + randomUUID().replaceAll('-', ''),
      shared = randomUUID();
    await c.query('INSERT INTO workspaces(id) VALUES($1)', [shared]);
    await c.query(
      "CREATE OR REPLACE VIEW _shared_workspace_ids AS SELECT id FROM workspaces WHERE id='" + shared + "'",
    );
    const inherited = await createEntry(c, shared, { kind: 'topic', name: '共享议题', state: 'confirmed' });
    const outsider = await createEntry(c, other, { kind: 'topic', name: '私有议题', state: 'confirmed' });
    await c.query('CREATE ROLE ' + role + ' NOLOGIN NOSUPERUSER NOBYPASSRLS');
    await c.query('GRANT USAGE ON SCHEMA ' + fixture.schema + ' TO ' + role);
    await c.query('GRANT SELECT ON ALL TABLES IN SCHEMA ' + fixture.schema + ' TO ' + role);
    await c.query('GRANT INSERT,UPDATE ON content_question_topics,kernel_registry_entries TO ' + role);
    await c.query('SET LOCAL ROLE ' + role);
    for (const id of ['', ws, other]) {
      await c.query("SELECT set_config('app.workspace_id',$1,true)", [id]);
      const seen = (await c.query('SELECT DISTINCT workspace_id FROM content_question_topics')).rows;
      expect(seen.map((r) => r.workspace_id)).toEqual(id ? [id] : []);
    }
    await c.query("SELECT set_config('app.workspace_id',$1,true)", [ws]);
    const add = (owner: string, group: string, question: string, topic: string) =>
      c.query(
        "INSERT INTO content_question_topics(workspace_id,scope_id,question_id,topic_id,origin) VALUES($1,$2,$3,$4,'rule')",
        [owner, group, question, topic],
      );
    await add(ws, scope, first, inherited.id);
    for (const [owner, group, question, topic] of [
      [ws, foreign, first, known],
      [ws, scope, alien, known],
      [ws, scope, first, outsider.id],
      [other, foreign, alien, outsider.id],
    ]) {
      await c.query('SAVEPOINT bad');
      await expect(add(owner, group, question, topic)).rejects.toThrow();
      await c.query('ROLLBACK TO bad');
    }
    const audited = await c.query(
      "SELECT decided_by,decided_at FROM content_question_topics WHERE workspace_id=$1 AND state='rejected'",
      [ws],
    );
    expect(audited.rows.length).toBeGreaterThan(0);
    expect(audited.rows.every((r) => r.decided_by === 'reviewer' && r.decided_at)).toBe(true);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
});
