import { randomUUID as uid } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import Fastify from 'fastify';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { installReplaySchema } from '../../helpers/storylineReplayDatabase.js';
import { registerScopesRoutes } from '../../../src/modules/meeting-notes/routes/scopes.js';
import { refreshWorkspaceSuggestions } from '../../../src/modules/meeting-notes/scope/suggestTriggers.js';

const ws = uid(),
  other = uid(),
  actor = uid(),
  app = Fastify();
let fixture: Awaited<ReturnType<typeof routingTestDatabase>>;
const [a, b, c, d, e, p, p2, x, y, alien] = Array.from({ length: 10 }, () => uid());
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (req: any) => {
    req.auth = { workspace: { id: ws }, user: { id: actor } };
  },
}));
vi.mock('../../../src/kernel/workspace/index.js', async (original) => ({
  ...(await original<object>()),
  withWorkspaceTx: (ws: string, work: any) => tx(ws, work),
}));
const sql = (s: string, params: unknown[] = []) => fixture.pool.query(s, params);
async function tx<T>(w: string, fn: (db: any) => Promise<T>) {
  const db = await fixture.pool.connect();
  try {
    await db.query('BEGIN');
    if (w !== ws) throw new Error('unexpected workspace');
    await db.query(`SET LOCAL app.workspace_id='${w}'`);
    const result = await fn(db);
    await db.query('COMMIT');
    return result;
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    db.release();
  }
}
beforeAll(async () => {
  fixture = await routingTestDatabase([ws, other]);
  await installReplaySchema(fixture.pool);
  await sql(`CREATE TABLE workspace_members(workspace_id uuid,user_id uuid);
 CREATE TABLE mn_runs(workspace_id uuid,id uuid DEFAULT gen_random_uuid(),module text DEFAULT 'mn',scope_kind text DEFAULT 'meeting',scope_id uuid,state text,created_at timestamptz DEFAULT now());
`);
  for (let i = 0; i < 2; i++)
    await sql(readFileSync('src/modules/meeting-notes/migrations/062-scope-review.sql', 'utf8'));
  await sql('INSERT INTO workspace_members VALUES($1,$2)', [ws, actor]);
  for (const [i, id] of [a, b, c, d, e].entries()) {
    await sql(
      "INSERT INTO assets(id,workspace_id,title,type,created_at) VALUES($1,$2,$3,'meeting_note','2026-12-10Z')",
      [id, ws, i === 3 ? '甲厂项目 乙厂项目' : '会议' + i],
    );
    if (i)
      await sql('INSERT INTO mn_runs(workspace_id,scope_id,state) VALUES($1,$2,$3)', [
        ws,
        id,
        i === 1 ? 'failed' : 'succeeded',
      ]);
  }
  for (const [id, name, kind] of [
    [p, '甲厂项目', 'project'],
    [p2, '乙厂项目', 'project'],
    [x, '甲方', 'client'],
    [y, '乙方', 'client'],
    [alien, '异区', 'project'],
  ])
    await sql('INSERT INTO mn_scopes(workspace_id,id,name,kind) VALUES($1,$2,$3,$4)', [
      id === alien ? other : ws,
      id,
      name,
      kind,
    ]);
  await sql('INSERT INTO mn_scope_members(workspace_id,meeting_id,scope_id) VALUES($1,$2,$3),($1,$2,$4)', [
    ws,
    e,
    p,
    x,
  ]);
  registerScopesRoutes(app, { engine: { deps: { db: { query: sql, withWorkspace: tx } } } } as never);
  await app.register((await import('../../../src/modules/content-library/routes/views.js')).knowledgeViewRoutes, {
    prefix: '/knowledge',
  });
  await refresh([d]);
});
afterAll(async () => {
  await app.close();
  await fixture?.close();
});
const refresh = (meetingIds?: string[]) =>
  refreshWorkspaceSuggestions(
    ws,
    { source: 'manual', meetingIds },
    { tx, loadLines: async () => ({ lines: [] }) },
  );
async function get(url: string) {
  const res = await app.inject(url);
  expect(res.statusCode, res.body).toBe(200);
  expect(res.headers['cache-control']).toBe('no-store');
  return res.json().data;
}
const review = (id: string) => get('/meetings/' + id + '/scope-review');
const post = (id: string, payload: object, key = uid()) =>
  app.inject({
    method: 'POST',
    url: '/meetings/' + id + '/scope-decisions',
    headers: { 'idempotency-key': key },
    payload,
  });
async function apply(id: string, payload: object) {
  const res = await post(id, { reviewVersion: (await review(id)).reviewVersion, kind: 'project', ...payload });
  expect(res.statusCode, res.body).toBe(200);
  expect(res.json().data.reviewVersion).toBe((await review(id)).reviewVersion);
  return res.json().data;
}
it('01/02 快照、搜索、跨页与禁止 scopeId', async () => {
  const pages = await Promise.all([0, 2, 4].map((n) => get('/scope-inbox?filter=all&limit=2&offset=' + n)));
  expect(pages[0].counts).toMatchObject({
    all: 5,
    analysis_attention: 2,
    missing_project: 4,
    no_project_candidate: 3,
    pending: 1,
    complete: 1,
  });
  expect(pages[2].counts).toEqual(pages[0].counts);
  expect(new Set(pages.flatMap((r) => r.items.map((i: any) => i.meetingId))).size).toBe(5);
  expect((await get('/scope-inbox?q=' + encodeURIComponent('甲厂'))).total).toBe(1);
  expect((await app.inject('/scope-inbox?scopeId=' + p)).statusCode).toBe(400);
});
it('04 无建议手选与两个相关方', async () => {
  for (const scopeId of [p, x, y])
    await apply(c, { action: 'assign', kind: scopeId === p ? 'project' : 'client', scopeId });
  expect((await review(c)).bindings.map((b: any) => b.origin)).toEqual(['manual', 'manual', 'manual']);
});
it('05/11 驳回、暂缓、重复刷新、另一类与恢复', async () => {
  const suggestionId = (await review(d)).suggestions[0].id;
  await apply(d, { action: 'reject', suggestionId });
  const first = await apply(d, { action: 'defer' });
  await refresh([d]);
  const ranked = await review(d);
  await refresh([d]);
  expect(ranked.deferredKinds).toEqual(first.deferredKinds);
  expect((await review(d)).reviewVersion).toBe(ranked.reviewVersion);
  expect((await review(d)).suggestions).toHaveLength(1);
  const needs = async () => (await get('/scope-inbox')).items.some((r: any) => r.meetingId === d);
  expect(await needs()).toBe(true);
  await apply(d, { kind: 'client', action: 'assign', scopeId: x });
  expect(await needs()).toBe(false);
  expect((await review(d)).deferredKinds).toEqual(['project']);
  await apply(d, { action: 'resume' });
  expect(await needs()).toBe(true);
});
it('06 真实并发、原键回执、异请求冲突及撤权', async () => {
  const key = uid(),
    payload = { reviewVersion: (await review(a)).reviewVersion, kind: 'project', action: 'assign', scopeId: p };
  const results = await Promise.all([post(a, payload, key), post(a, payload, key)]);
  expect(results[0].json().data).toBeDefined();
  expect(results[1].json()).toMatchObject({ data: results[0].json().data });
  expect((await post(a, payload)).json().code).toBe('REVIEW_STALE');
  expect((await post(a, { ...payload, scopeId: p2 }, key)).json().code).toBe('IDEMPOTENCY_CONFLICT');
  expect((await sql('SELECT FROM mn_scope_decisions WHERE meeting_id=$1', [a])).rowCount).toBe(1);
  await sql('UPDATE workspace_members SET user_id=$1', [other]);
  expect((await post(a, payload, key)).statusCode).toBe(403);
  await sql('UPDATE workspace_members SET user_id=$1', [actor]);
});
it('07 手动刷新权限矩阵、空交集与无正式副作用', async () => {
  const state = async () => (await sql('SELECT * FROM mn_scope_members ORDER BY scope_id,meeting_id')).rows;
  const before = await state();
  for (const policy of [
    {},
    { scopes: true, intake: true, backfill: true, growth: true, subjects: true },
    { paused: true },
    { pilotScopeId: p },
    { pilotScopeId: uid() },
  ]) {
    await sql('UPDATE workspaces SET settings=$1 WHERE id=$2', [{ storylineAutomation: policy }, ws]);
    const single = await refresh([d, d]);
    const all = await refresh();
    if (policy.paused || policy.pilotScopeId) expect(single.meetings).toBe(0);
    if (policy.paused || (policy.pilotScopeId && policy.pilotScopeId !== p)) expect(all.meetings).toBe(0);
    expect(await state()).toEqual(before);
  }
  await sql("UPDATE workspaces SET settings='{}'");
  expect((await sql('SELECT FROM cl_storyline_growth_events')).rowCount).toBe(0);
});
it('03/08 来源撤销、跨区目标、批量及指定刷新', async () => {
  const suggestion = uid();
  await sql(
    `INSERT INTO mn_scope_suggestions(id,meeting_id,workspace_id,scope_kind,scope_id,score,rank,source,reasons)
 VALUES($1,$2,$3,'project',$4,1,1,'manual',$5)`,
    [suggestion, b, ws, p, JSON.stringify([{ signal: 'people', text: '秘密', sources: [e], weight: 1 }])],
  );
  const data = await review(b);
  expect(data.sourceTitles[e]).toBe('会议4');
  expect(data.evidence[0]).toMatchObject({ meetingId: e, anchors: [], excerpt: null });
  expect(JSON.stringify(data)).not.toContain('秘密');
  await sql('UPDATE assets SET is_hidden=true WHERE id=$1', [e]);
  expect((await review(b)).suggestions).toEqual([]);
  expect(
    (
      await post(b, {
        reviewVersion: (await review(b)).reviewVersion,
        kind: 'project',
        action: 'assign',
        scopeId: alien,
      })
    ).statusCode,
  ).toBe(422);
  await sql('UPDATE assets SET is_hidden=true WHERE id=$1', [b]);
  await expect(refresh([a, b])).rejects.toMatchObject({ code: 'NOT_FOUND' });
  const batch = await app.inject({
    method: 'POST',
    url: '/scope-suggestions/batch',
    payload: { ids: [suggestion], action: 'reject' },
  });
  expect(batch.json()).toEqual({ processed: 0, skipped: 1 });
  expect((await app.inject('/meetings/' + b + '/scope-review')).statusCode).toBe(404);
});
it('10/12 关闭写入保留旧页，改选二次确认、锁定及回滚', async () => {
  const payload = {
    kind: 'project',
    action: 'assign',
    scopeId: p2,
    reviewVersion: (await review(a)).reviewVersion,
  };
  expect((await post(a, payload)).json().code).toBe('PROJECT_CONFLICT');
  await apply(a, { ...payload, expectedProjectId: p });
  await sql(`UPDATE mn_scopes SET metadata='{"locked":true}' WHERE id=$1`, [p2]);
  expect(
    (
      await post(a, {
        ...payload,
        scopeId: p,
        expectedProjectId: p2,
        reviewVersion: (await review(a)).reviewVersion,
      })
    ).json().code,
  ).toBe('PROJECT_CONFLICT');
  vi.stubEnv('MN_SCOPE_REVIEW_WRITES', 'false');
  try {
    expect((await post(a, payload)).statusCode).toBe(403);
    expect((await app.inject('/scope-suggestions')).statusCode).toBe(200);
    expect((await review(a)).bindings[0].scopeId).toBe(p2);
  } finally {
    vi.unstubAllEnvs();
  }
});
it('旧路径校验两端，人工解绑使旧版本失效，排除不可绕过', async () => {
  const url = '/scopes/' + x + '/bindings';
  const before = await review(c);
  const change = await app.inject({ url: url + '/' + c, method: 'DELETE' });
  expect(change.statusCode, change.body).toBe(200);
  expect(
    (await post(c, { kind: 'client', action: 'assign', scopeId: x, reviewVersion: before.reviewVersion })).json()
      .code,
  ).toBe('REVIEW_STALE');
  expect((await app.inject({ method: 'POST', url, payload: { meetingId: c } })).statusCode).toBe(422);
  expect(
    (await app.inject({ method: 'POST', url: '/scopes/' + alien + '/bindings', payload: { meetingId: c } }))
      .statusCode,
  ).toBe(404);
  expect((await app.inject('/scopes/' + p + '/meetings')).json().meetingIds).toContain(c);
  expect(
    (await app.inject('/meetings/' + c + '/scope-bindings'))
      .json()
      .items.map((i: any) => i.scopeId)
      .sort(),
  ).toEqual([p, y].sort());
});
it('改选同步采纳目标，旧批次并发不能覆盖；审计失败回滚', async () => {
  const m = uid();
  await sql("INSERT INTO assets(id,workspace_id,title,type) VALUES($1,$2,'甲厂项目 乙厂项目','meeting_note')", [
    m,
    ws,
  ]);
  await sql("UPDATE mn_scopes SET metadata='{}' WHERE id=$1", [p2]);
  await refresh([m]);
  const current = await review(m);
  const [first, second] = current.suggestions;
  const body = {
    action: 'replace',
    kind: 'project',
    suggestionId: first.id,
    scopeId: second.scopeId,
    reviewVersion: current.reviewVersion,
  };
  await sql("ALTER TABLE mn_scope_decisions ADD CONSTRAINT simulated_failure CHECK(action<>'replace') NOT VALID");
  expect((await post(m, body)).statusCode).toBe(503);
  expect((await review(m)).reviewVersion).toBe(current.reviewVersion);
  await sql('ALTER TABLE mn_scope_decisions DROP CONSTRAINT simulated_failure');
  await apply(m, body);
  const states = await sql('SELECT state FROM mn_scope_suggestions WHERE meeting_id=$1 ORDER BY state', [m]);
  expect(states.rows.map((r) => r.state)).toEqual(['accepted', 'rejected']);
  const stale = uid();
  await sql(
    "INSERT INTO mn_scope_suggestions(id,workspace_id,meeting_id,scope_id,scope_kind,rank,score,source) VALUES($1,$2,$3,$4,'project',1,1,'manual')",
    [stale, ws, c, p2],
  );
  const [batch, attempt] = await Promise.all([
    app.inject({ method: 'POST', url: '/scope-suggestions/batch', payload: { action: 'accept', ids: [stale] } }),
    post(c, { kind: 'project', action: 'assign', scopeId: p2, reviewVersion: (await review(c)).reviewVersion }),
  ]);
  expect(batch.json()).toEqual({ processed: 0, skipped: 1 });
  expect(attempt.statusCode).toBe(409);
  expect((await review(c)).bindings.find((b: any) => b.kind === 'project').scopeId).toBe(p);
});
it('撤销授权来源后，旧建议、选择器与批量都不泄露该项', async () => {
  const suggestion = uid(),
    id = uid();
  await sql("INSERT INTO assets(id,workspace_id,title,type) VALUES($1,$2,'核对','meeting_note')", [id, ws]);
  await sql(
    `INSERT INTO mn_scope_suggestions(id,meeting_id,workspace_id,scope_kind,scope_id,score,rank,source,reasons)
 VALUES($1,$2,$3,'project',$4,1,1,'manual',$5)`,
    [suggestion, id, ws, p, JSON.stringify([{ signal: 'people', text: '隐私', weight: 1, sources: [e] }])],
  );
  for (const url of ['/scope-suggestions', '/scope-suggestions/selection']) {
    const r = await app.inject(url);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.body).not.toContain(suggestion);
  }
  for (const action of ['accept', 'reject']) {
    const r = await app.inject({
      method: 'POST',
      url: '/scope-suggestions/batch',
      payload: { ids: [suggestion], action },
    });
    expect(r.json()).toEqual({ skipped: 1, processed: 0 });
  }
  expect((await review(id)).bindings).toHaveLength(0);
});
it('最新失败标明旧结果，非会议任务不覆盖，可见性先于计数', async () => {
  const id = uid();
  await sql("INSERT INTO assets(id,workspace_id,title,type) VALUES($1,$2,'仅此一场','meeting_note')", [id, ws]);
  await sql(
    `INSERT INTO mn_runs(workspace_id,scope_id,state,scope_kind,created_at) VALUES
 ($1,$2,'succeeded','meeting','2026-12-12Z'),($1,$2,'failed','meeting','2026-12-14Z'),($1,$2,'running','project','2026-12-15Z')`,
    [ws, id],
  );
  expect((await review(id)).analysis).toMatchObject({ state: 'failed', stale: true });
  await sql("UPDATE assets SET confidentiality='secret' WHERE id=$1", [id]);
  const r = await app.inject('/scope-inbox?q=' + encodeURIComponent('仅此一场'));
  expect(r.json()).toMatchObject({ data: { counts: { all: 0 } }, meta: { display_state: 'empty' } });
});
it('A → C → D → E 使用真实投影，归属后可查同一承诺，撤权后消失', async () => {
  const id = uid(),
    task = uid();
  await sql("INSERT INTO assets(id,workspace_id,title,type) VALUES($1,$2,'甲厂项目','meeting_note')", [id, ws]);
  await sql(
    "INSERT INTO mn_commitments(id,workspace_id,meeting_id,text,state,anchor_turns) VALUES($1,$2,$3,'交付凭证','on_track',ARRAY[3])",
    [task, ws, id],
  );
  const board = '/knowledge/storylines/board?meetingOnly=true&scopeId=' + p;
  expect(JSON.stringify(await get(board))).not.toContain(task);
  const request = () =>
    app.inject({ method: 'POST', url: '/scope-suggestions/refresh', payload: { meetingIds: [id, id] } });
  const r = await request();
  expect(r.statusCode, r.body).toBe(200);
  expect(r.json()).toMatchObject({ meetings: 1, suggested: 1, written: 1 });
  expect((await request()).json().written).toBe(0);
  const candidate = (await review(id)).suggestions[0];
  expect(candidate.reasons[0].signal).toBe('mention');
  const result = await apply(id, { action: 'accept', suggestionId: candidate.id });
  expect(result.bindings[0].scopeId).toBe(p);
  const projection = await get(board);
  expect(projection.unassigned).toContainEqual(expect.objectContaining({ id: task, meetingId: id, anchors: [3] }));
  expect(projection.availability.growth).toBe('enabled');
  expect(projection.items).toEqual([]); // 无第二场证据时仍属于线外事项。
  await sql('UPDATE assets SET metadata=\'{"archived":true}\' WHERE id=$1', [id]);
  expect(JSON.stringify(await get(board))).not.toContain(task);
  expect((await request()).statusCode).toBe(404);
});
