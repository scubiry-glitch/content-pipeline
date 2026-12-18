import { randomUUID as uid } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import Fastify from 'fastify';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { installReplaySchema } from '../../helpers/storylineReplayDatabase.js';
import { registerScopesRoutes } from '../../../src/modules/meeting-notes/routes/scopes.js';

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
});
afterAll(async () => {
  await app.close();
  await fixture?.close();
});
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
const person = uid(),
  org = uid(),
  itemId = uid();
let decision: string;
const read = () => get('/meetings/' + a + '/scope-follow-up');
const impact = () => get('/scope-decisions/' + decision + '/impact');
const subject = (id: string, kind: string) => '/subjects/' + id + '/history?kind=' + kind;
const save = (payload: object, key = uid()) =>
  app.inject({
    method: 'POST',
    url: '/scope-decisions/' + decision + '/clarifications',
    headers: { 'idempotency-key': key },
    payload,
  });
const base = { itemKind: 'commitment', itemId };
const body = {
  ...base,
  action: 'save',
  version: 0,
  note: '签收后交付',
  boundary: '限首单',
  validFrom: '2026-01-01T00:00:00Z',
  validUntil: '2090-01-01T00:00:00Z',
  commissionerId: org,
};

it('人物、项目与组织仅按明确身份读取，实际账本按 ID 回链', async () => {
  await sql(`ALTER TABLE mn_people ADD COLUMN aliases text[],ADD COLUMN metadata jsonb;
 ALTER TABLE mn_meeting_participants ADD COLUMN status text DEFAULT 'confirmed',ADD COLUMN confirmed_at timestamptz,ADD COLUMN created_at timestamptz DEFAULT now();
 CREATE TABLE mn_role_trajectory_points(meeting_id uuid,person_id uuid,scope_id uuid,role_label text,detected_at timestamptz DEFAULT now());
 `);
  for (let i = 0; i < 2; i++)
    await sql(readFileSync('src/modules/meeting-notes/migrations/063-scope-clarifications.sql', 'utf8'));
  await sql("INSERT INTO mn_people VALUES($1,$2,'甲厂项目',ARRAY['甲'])", [person, ws]);
  await sql(
    "INSERT INTO kernel_registry_entries(id,workspace_id,kind,role,state,name) VALUES($1,$2,'entity','company','confirmed','甲厂项目')",
    [org, ws],
  );
  await sql('INSERT INTO mn_meeting_participants(meeting_id,confirmed_person_id) VALUES($1,$3),($2,$3)', [
    a,
    b,
    person,
  ]);
  await sql("INSERT INTO mn_role_trajectory_points(meeting_id,person_id,role_label) VALUES($1,$2,'proposer')", [
    a,
    person,
  ]);
  await sql(
    "INSERT INTO mn_commitments(workspace_id,id,meeting_id,text,state,anchor_turns,person_id) VALUES($1,$2,$3,'交付','on_track',ARRAY[7],$4)",
    [ws, itemId, a, person],
  );
  decision = (await apply(a, { action: 'assign', scopeId: p })).decisionId;
  const result = await read();
  expect(result.decisions[0]).toMatchObject({ id: decision, effective: true });
  expect(result.items).toMatchObject([{ id: itemId, anchors: [7], owner: '甲厂项目' }]);
  expect(result.references).toEqual([]);
  expect((await get(subject(person,'person'))).events.find((e:{meetingId:string})=>e.meetingId===a).related)
    .toEqual([{id:itemId,kind:'commitment',text:'交付'}]);
  expect((await get(subject(p,'project'))).events.find((e:{meetingId:string})=>e.meetingId===a).related).toEqual([]);
  expect((await get(subject(person, 'person'))).events).toContainEqual(
    expect.objectContaining({ meetingId: a, roles: [{ label: 'proposer', state: 'inferred' }] }),
  );
  expect((await get(subject(p, 'project') + '&asOf=2020-01-01T00:00:00Z')).events).toEqual([]);
  for (const id of [alien, x, person]) expect((await app.inject(subject(id, 'project'))).statusCode).toBe(404);
});
it('主体目录按类型、别名、工作区和分页返回，相关方不会混入项目', async () => {
  const list = await get('/subjects?kind=person&q=' + encodeURIComponent('甲'));
  expect(list.items).toMatchObject([{ id: person, aliases: ['甲'] }]);
  expect((await get('/subjects?kind=organization')).items.map((r: any) => r.id)).toEqual([org]);
  const page = await get('/subjects?kind=project&limit=1');
  expect(page.total).toBe(2);
  expect(page.items).toHaveLength(1);
  expect((await get('/subjects?kind=project&offset=1')).items[0].id).not.toBe(page.items[0].id);
  expect((await app.inject('/subjects?kind=client')).statusCode).toBe(400);
});
it('单场自动补建议只读，尊重暂缓、试点和已生成的建议', async () => {
  const url = '/meetings/' + b + '/scope-recommendations';
  const before = await review(b);
  const hints = await get(url);
  expect(hints.sourceTitles[a]).toBe('会议0');
  expect(hints.items).toContainEqual(
    expect.objectContaining({ kind: 'project', scopeId: p, name: '甲厂项目', sources: [a] }),
  );
  expect((await review(b)).reviewVersion).toBe(before.reviewVersion);
  await sql(
    "INSERT INTO mn_scope_suggestions(workspace_id,meeting_id,scope_id,scope_kind,rank,score,source) VALUES($1,$2,$3,'project',1,1,'manual')",
    [ws, d, p],
  );
  expect((await get('/meetings/' + d + '/scope-recommendations')).items).toEqual([]);
  await sql(`UPDATE workspaces SET settings='{"storylineAutomation":{"pilotScopeId":null}}' WHERE id=$1`, [ws]);
  expect((await get(url)).state).toBe('paused');
  await sql("UPDATE workspaces SET settings='{}' WHERE id=$1", [ws]);
  await apply(b, { action: 'defer' });
  expect((await get(url)).items).toEqual([]);
  await apply(b, { action: 'resume' });
});
it('只读影响不产生建议或修改决定', async () => {
  const counts = async () =>
    (
      await sql(
        'SELECT (SELECT count(*) FROM mn_scope_suggestions) AS suggestions,(SELECT count(*) FROM mn_scope_decisions) AS decisions',
      )
    ).rows;
  const before = await counts();
  const result = await impact();
  expect(result.state).toBe('computed');
  expect(result.items).toContainEqual(expect.objectContaining({ meetingId: b, without: [] }));
  await sql(`UPDATE workspaces SET settings='{"storylineAutomation":{"paused":true}}' WHERE id=$1`, [ws]);
  expect(await impact()).toMatchObject({ state: 'not_computed', reason: 'policy' });
  await sql("UPDATE workspaces SET settings='{}' WHERE id=$1", [ws]);
  expect(await counts()).toEqual(before);
});
it('投影失效时区分预览失败和回链降级，修复后可重试', async () => {
  await sql('ALTER VIEW v_question_ledger RENAME TO paused_question_ledger');
  try {
    const failure = await app.inject('/scope-decisions/' + decision + '/impact');
    expect(failure.statusCode).toBe(503);
    expect(failure.json()).toMatchObject({ state: 'failed', code: 'IMPACT_FAILED' });
    const response = await app.inject('/meetings/' + a + '/scope-follow-up');
    expect(response.json()).toMatchObject({
      meta: { display_state: 'degraded' },
      data: { references: null, items: [{ id: itemId }] },
    });
  } finally {
    await sql('ALTER VIEW paused_question_ledger RENAME TO v_question_ledger');
  }
  expect((await impact()).state).toBe('computed');
});
it('澄清幂等、并发保护、可更正与撤回，相关方分组不可充当机构', async () => {
  expect((await save({ ...body, validUntil: body.validFrom })).statusCode).toBe(400);
  expect((await save({ ...body, commissionerId: x })).statusCode).toBe(422);
  expect((await save({ ...body, itemId: uid() })).statusCode).toBe(404);
  const key = uid(),
    r = await save(body, key);
  expect(r.statusCode, r.body).toBe(200);
  expect((await save(body, key)).json().data).toEqual(r.json().data);
  expect((await save({ ...body, note: '冲突' }, key)).statusCode).toBe(409);
  expect((await save(body)).statusCode).toBe(409);
  expect((await save({ ...body, version: 1, boundary: '仅本周' })).statusCode).toBe(200);
  expect((await get(subject(org, 'organization'))).events[0].notes).toMatchObject([
    { boundary: '仅本周', version: 2, anchors: [7] },
  ]);
  expect((await get(subject(org, 'organization') + '&asOf=' + body.validUntil)).events).toEqual([]);
  expect((await save({ ...base, version: 2, action: 'withdraw' })).statusCode).toBe(200);
  expect((await get(subject(org, 'organization'))).events).toEqual([]);
  expect((await read()).notes.map((n: any) => n.version)).toEqual([3, 2, 1]);
});
it('承诺回查只返回对应事项，撤权后不再暴露正文或澄清', async () => {
  const url = '/meetings/' + a + '/scope-follow-up?commitmentId=' + itemId;
  expect(await get(url)).toMatchObject({ notes: [], organizations: [], writable: false, items: [{ id: itemId }] });
  expect((await app.inject(url + '&scopeId=' + alien)).statusCode).toBe(404);
  await sql("UPDATE mn_commitments SET confidentiality='secret' WHERE id=$1", [itemId]);
  expect((await app.inject(url)).statusCode).toBe(404);
  expect(await read()).toMatchObject({ notes: [], items: [] });
  await sql("UPDATE mn_commitments SET confidentiality='internal' WHERE id=$1", [itemId]);
});
it('改绑与隐藏后丢弃失效依据', async () => {
  await apply(a, { action: 'assign', scopeId: p2, expectedProjectId: p });
  expect(await impact()).toMatchObject({ state: 'not_computed', reason: 'superseded' });
  expect((await save({ ...body, version: 3 })).statusCode).toBe(409);
  await sql('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [ws, a]);
  expect((await app.inject('/meetings/' + a + '/scope-follow-up')).statusCode).toBe(404);
  expect((await get(subject(person, 'person'))).events.map((e: any) => e.meetingId)).toEqual([b]);
});
it('新分组审核不覆盖已有项目，按会议同步处理待审建议，隐藏证据后拒绝决议', async () => {
  await sql(readFileSync('src/modules/meeting-notes/migrations/051-scope-candidates.sql', 'utf8'));
  await sql('ALTER TABLE mn_scopes ADD COLUMN steward_person_ids uuid[]');
  const first = uid(),
    hidden = uid();
  for (const [id, source] of [
    [first, e],
    [hidden, a],
  ]) {
    await sql(
      "INSERT INTO kernel_registry_entries(id,workspace_id,kind,role,state,name) VALUES($1,$2,'scope','project','candidate',$3)",
      [id, ws, '测试项目' + id],
    );
    await sql(
      "INSERT INTO mn_scope_candidate_reviews(workspace_id,entry_id,kind,evidence) VALUES($1,$2,'project',$3)",
      [ws, id, [source, d]],
    );
  }
  await sql("UPDATE assets SET content='同一份会议转写' WHERE id=ANY($1::text[])",[[e,d]]);
  const options = await app.inject('/scope-candidates');
  expect(options.json().items.map((i: any) => i.id)).toEqual([first]);
  expect(options.json().items[0].preview).toMatchObject({sources:1,eligible:1,skipped:1});
  expect(options.json().items[0]).not.toHaveProperty('evidence');
  expect((await app.inject('/scope-candidates')).json()).toEqual(options.json());
  const accept = (id: string) =>
    app.inject({ method: 'POST', url: '/scope-candidates/' + id + '/decide', payload: { action: 'create' } });
  expect((await accept(hidden)).statusCode).toBe(409);
  const response = await accept(first);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toMatchObject({ bound: 1, skipped: 1 });
  expect((await review(e)).bindings).toContainEqual(expect.objectContaining({ scopeId: p }));
  expect((await review(d)).suggestions).toEqual([]);
  expect((await get('/meetings/' + d + '/scope-follow-up')).decisions[0].effective).toBe(true);
});
