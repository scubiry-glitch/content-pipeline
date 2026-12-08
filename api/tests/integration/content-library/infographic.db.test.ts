import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { beforeAll, afterAll, expect, it, vi } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { evaluateSingleUseEgress } from '../../../src/kernel/egress/index.js';
import { createEntry } from '../../../src/kernel/registry/index.js';
import { knowledgeViewRoutes } from '../../../src/modules/content-library/routes/views.js';
import { createGeminiRenderer } from '../../../src/modules/content-library/infographics/renderer.js';
import { routeKey } from '../../../src/modules/content-library/storylines/ruleRouting.js';
const [ws, other, scope, foreign, id] = Array.from({ length: 5 }, () => randomUUID()),
  line = routeKey('shipping');
const app = Fastify(),
  doc = { kind: 'document', id },
  question = { kind: 'meeting_question', id };
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGMQMgmrmLUHAAYnAmsO3tV6AAAAAElFTkSuQmCC';
let afterAdmission: (() => Promise<void>) | undefined;
let fixture: Awaited<ReturnType<typeof routingTestDatabase>>,
  actor = 'reader',
  via = 'session',
  onSend: () => Promise<void> = async () => {};
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (req: any) => {
    req.auth = { workspace: { id: ws }, user: { id: actor }, via };
  },
}));
vi.mock('../../../src/db/connection.js', async (orig) => ({
  ...(await orig<object>()),
  getClient: () => fixture.pool.connect(),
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
      if (afterAdmission && r?.allowed) {
        const change = afterAdmission;
        afterAdmission = undefined;
        await change();
      }
      return r;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  },
}));
const transport = vi.fn(async (_url: string, init: RequestInit) => {
  const audit = await fixture.pool.query(
    "SELECT decision FROM kernel_egress_audit WHERE workspace_id=$1 AND channel='infographic' AND decision IN ('allowed','confirmed_allowed') ORDER BY created_at DESC LIMIT 1",
    [ws],
  );
  expect(['allowed', 'confirmed_allowed']).toContain(audit.rows[0]?.decision);
  expect(init.redirect).toBe('error');
  await onSend();
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png } }] } }],
    }),
  );
});
const send = (
  members: object[],
  confirmation?: object,
  query = '?workspaceId=' + ws + '&scopeId=' + scope,
  extra = {},
) =>
  app.inject({
    method: 'POST',
    url: '/knowledge/storylines/' + line + '/infographic' + query,
    payload: { members, confirmation, ...extra },
  });
const policy = (enabled: boolean, limit = 10) =>
  fixture.pool.query('UPDATE workspaces SET settings=$2 WHERE id=$1', [
    ws,
    { contentLibraryModelJobs: { infographic: { enabled, dailyLimit: limit } } },
  ]);
beforeAll(async () => {
  fixture = await routingTestDatabase([ws, other]);
  const db = fixture.pool;
  await db.query(`CREATE TABLE mn_scopes(id uuid PRIMARY KEY,workspace_id uuid);
 ALTER TABLE assets ADD COLUMN updated_at timestamptz, ADD COLUMN created_at timestamptz, ADD COLUMN content text;
 ALTER TABLE v_question_ledger ADD COLUMN updated_at timestamptz, ADD COLUMN created_at timestamptz,ADD COLUMN source text,ADD COLUMN display_state text,ADD COLUMN proposed_relation_count integer,ADD COLUMN last_meeting uuid;
 CREATE TABLE mn_open_questions(id uuid PRIMARY KEY,workspace_id uuid); CREATE TABLE mn_decisions(id uuid); CREATE TABLE mn_commitments(id uuid); CREATE TABLE mn_risks(id uuid); CREATE TABLE mn_assumptions(id uuid); CREATE TABLE mn_judgments(id uuid)`);
  await db.query(readFileSync('src/db/migrations/049-confidentiality-and-egress-audit.sql', 'utf8'));
  await db.query(readFileSync('src/modules/content-library/migrations/023-model-jobs.sql', 'utf8'));
  await db.query('INSERT INTO mn_scopes VALUES($1,$2),($3,$4)', [scope, ws, foreign, other]);
  const s = await createEntry(db, ws, { name: '海港', kind: 'entity', role: 'subject', state: 'confirmed' }),
    t = await createEntry(db, ws, { name: '交付', kind: 'topic', state: 'confirmed' });
  await db.query("INSERT INTO content_dashboard_config VALUES($1,'route','shipping',$2,$3,$4)", [
    ws,
    { matchAny: ['交付'], subjectsAny: ['海港'], signal: 'high' },
    t.id,
    s.id,
  ]);
  for (const [asset, title, privacy] of [
    [id, '海港交付·公开资料', 'public'],
    ['extra', '海港交付·未选资料', 'public'],
    ['hidden', '海港交付·受限附件', 'secret'],
  ]) {
    await db.query(
      "INSERT INTO assets(workspace_id,id,title,source_kind,confidentiality,metadata,content) VALUES($1,$2,$3,'document',$4,$5,'只选摘录。无关全文。')",
      [
        ws,
        asset,
        title,
        privacy,
        {
          scopeId: scope,
          documentL1: {
            points: [
              { unit: 'paragraph', index: 1, text: '只选摘录。' },
              { unit: 'page', index: 2, text: '伪造摘录' },
            ],
          },
        },
      ],
    );
    await db.query("INSERT INTO content_document_candidates VALUES($1,$2,'cited')", [ws, asset]);
  }
  await db.query(
    "INSERT INTO v_question_ledger(workspace_id,id,text,scope_ids) VALUES($1,$2,'海港交付·敏感问题',ARRAY[$3::uuid])",
    [ws, id, scope],
  );
  await db.query("INSERT INTO mn_open_questions VALUES($1,$2,'secret')", [id, ws]);
  await app.register(knowledgeViewRoutes, {
    prefix: '/knowledge',
    infographicRenderer: createGeminiRenderer('isolated-image-model', 'mock-only', transport),
  });
});
afterAll(async () => {
  await app.close();
  await fixture?.close();
});
it('商密先拦，确认只能由原会话操作者使用一次；拒绝、缓存和允许均经过持久审计', async () => {
  await policy(true);
  const mixed = [question, doc];
  const first = await send(mixed);
  expect(first.statusCode, first.body).toBe(403);
  const gate = first.json().gate;
  expect(gate).toMatchObject({
    highestConfidentiality: 'secret',
    decision: 'blocked',
    secretItemIds: ['meeting_question:' + id],
  });
  expect(transport).not.toHaveBeenCalled();
  const proof = { auditId: gate.auditId, reason: '逐项核对本次材料' };
  actor = 'other-reader';
  expect((await send(mixed, proof)).statusCode).toBe(403);
  actor = 'reader';
  via = 'api-key';
  expect((await send(mixed, proof)).statusCode).toBe(403);
  via = 'session';
  const pair = await Promise.all([
    send(mixed, proof),
    send([doc, question], { ...proof, auditId: proof.auditId.toUpperCase() }),
  ]);
  expect(pair.map((r) => r.statusCode).sort()).toEqual([200, 403]);
  expect(transport).toHaveBeenCalledTimes(1);
  const img = pair.find((r) => r.statusCode === 200)!.json();
  expect(img).toMatchObject({ status: 'generated', image: { mimeType: 'image/png', data: png } });
  const sent = String(transport.mock.calls[0][1].body);
  expect(sent).toContain('只选摘录');
  expect(sent).toContain('敏感问题');
  for (const v of ['伪造摘录', '无关全文', '受限附件', '未选资料']) expect(sent).not.toContain(v);
  const next = await send(mixed);
  expect(next.statusCode).toBe(403);
  expect((await send(mixed, { ...proof, auditId: next.json().gate.auditId })).json().status).toBe('cached');
  expect(transport).toHaveBeenCalledTimes(1);
  const rows = await fixture.pool.query(
    "SELECT * FROM kernel_egress_audit WHERE workspace_id=$1 AND decision='confirmed_allowed' ORDER BY created_at",
    [ws],
  );
  expect(rows.rows).toHaveLength(2);
  expect(rows.rows[0]).toMatchObject({
    channel: 'infographic',
    actor_id: 'reader',
    confirmed_by: 'reader',
    highest_confidentiality: 'secret',
    payload_hash: gate.payloadHash,
  });
  expect(rows.rows[0].reason).toContain(gate.auditId);
  expect(rows.rows[0].item_ids.sort()).toEqual(['document:' + id, 'meeting_question:' + id].sort());
  expect(JSON.stringify(rows.rows)).not.toContain('敏感问题');
});
it('选中证据、密级、工作区、范围和正文在服务端核对；公开项可独立生成，旧确认不随内容变更生效', async () => {
  const before = transport.mock.calls.length,
    first = (await send([question])).json();
  expect(
    (await send([question], undefined, undefined, { confirmedBy: 'reader', humanConfirmed: true })).statusCode,
  ).toBe(400);
  expect((await send([{ kind: 'document', id: 'hidden' }])).statusCode).toBe(404);
  expect((await send([doc], undefined, '?workspaceId=' + other + '&scopeId=' + foreign)).statusCode).toBe(403);
  expect((await send([doc], undefined, '?workspaceId=' + ws + '&scopeId=' + foreign)).statusCode).toBe(404);
  expect((await send([doc], { auditId: first.gate.auditId, reason: '换选公开项' })).statusCode).toBe(409);
  await fixture.pool.query("UPDATE v_question_ledger SET text='海港交付·新版问题' WHERE id=$1", [id]);
  expect((await send([question], { auditId: first.gate.auditId, reason: '原内容确认' })).statusCode).toBe(403);
  expect(transport.mock.calls.length).toBe(before);
  const r = await send([doc]);
  expect(r.statusCode, r.body).toBe(200);
  expect(r.json().gate.highestConfidentiality).toBe('public');
  expect(String(transport.mock.calls.at(-1)![1].body)).not.toContain('新版问题');
  await policy(false);
  expect((await send([doc])).json().status).toBe('disabled');
  expect(transport.mock.calls.length).toBe(before + 1);
});

it('发送前复查密级，发送后复查可见性；配额、错误图片和审计失败都不能变成可下载结果', async () => {
  const db = fixture.pool;
  await policy(true);
  let calls = transport.mock.calls.length;
  await db.query("UPDATE mn_open_questions SET confidentiality='internal' WHERE id=$1", [id]);
  afterAdmission = async () => {
    await db.query("UPDATE mn_open_questions SET confidentiality='secret' WHERE id=$1", [id]);
  };
  const race = await send([question]);
  expect(race.statusCode).toBe(409);
  expect(race.json()).toMatchObject({ modelCalls: 0, status: 'changed' });
  expect(transport.mock.calls.length).toBe(calls);
  const added = { kind: 'document', id: 'extra' };
  onSend = async () => {
    await db.query("UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id='extra'", [ws]);
    onSend = async () => {};
  };
  const revoked = await send([added]);
  expect(revoked.statusCode).toBe(409);
  expect(revoked.json().image).toBeUndefined();
  expect(transport.mock.calls.length).toBe(++calls);
  await db.query(
    "UPDATE assets SET is_hidden=false,title='海港交付·补充说明' WHERE workspace_id=$1 AND id='extra'",
    [ws],
  );
  await policy(true, 0);
  const limit = await send([added]);
  expect(limit.json()).toMatchObject({ status: 'limited', modelCalls: 0 });
  expect(transport.mock.calls.length).toBe(calls);
  await policy(true);
  transport.mockImplementationOnce(
    async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ inlineData: { mimeType: 'text/html', data: 'b29wcw==' } }] } }],
        }),
      ),
  );
  const broken = await send([added]);
  expect(broken.json()).toMatchObject({ status: 'failed', modelCalls: 1 });
  expect(broken.json().image).toBeUndefined();
  calls++;
  const retry = await send([added]);
  expect(retry.json().status).toBe('generated');
  expect(transport.mock.calls.length).toBe(++calls);
  await db.query(
    "CREATE FUNCTION reject_test_egress() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test audit unavailable'; END $$",
  );
  await db.query(
    'CREATE TRIGGER unavailable BEFORE INSERT ON kernel_egress_audit FOR EACH ROW EXECUTE FUNCTION reject_test_egress()',
  );
  try {
    expect((await send([doc, added])).statusCode).toBe(500);
    expect(transport.mock.calls.length).toBe(calls);
  } finally {
    await db.query('DROP TRIGGER unavailable ON kernel_egress_audit');
  }
});

it('会议证据继承更严格的来源密级，确认绑定目的地及权限，不把原始会议内容放进请求', async () => {
  const db = fixture.pool,
    meeting = randomUUID();
  await policy(true);
  await db.query(
    "INSERT INTO assets(workspace_id,id,title,source_kind,confidentiality,content) VALUES($1,$2,'不可外发的上游标题','meeting','secret','不在所选证据中的原始会议全文')",
    [ws, meeting],
  );
  await db.query('UPDATE v_question_ledger SET first_meeting=$2 WHERE id=$1', [id, meeting]);
  await db.query("UPDATE mn_open_questions SET confidentiality='internal' WHERE id=$1", [id]);
  const gate = (await send([question])).json().gate;
  expect(gate.highestConfidentiality).toBe('secret');
  const res = await send([question], { auditId: gate.auditId, reason: '仅核对已选问题' });
  expect(res.json().status).toBe('generated');
  const prompt = String(transport.mock.calls.at(-1)![1].body);
  expect(prompt).not.toContain('不可外发的上游标题');
  expect(prompt).not.toContain('原始会议全文');
  await db.query('UPDATE v_question_ledger SET first_meeting=NULL WHERE id=$1', [id]);
  expect((await send([question])).json().gate.highestConfidentiality).toBe('internal');
});

it('仅有追加审计权限的角色也能逐次确认，目的地或工作区变化后原凭据失效', async () => {
  const c = await fixture.pool.connect(),
    role = 'ig_test_' + randomUUID().replaceAll('-', '');
  try {
    await c.query('BEGIN');
    await c.query('CREATE ROLE ' + role + ' NOLOGIN NOSUPERUSER NOBYPASSRLS');
    await c.query('GRANT USAGE ON SCHEMA ' + fixture.schema + ' TO ' + role);
    await c.query('GRANT SELECT,INSERT ON kernel_egress_audit TO ' + role);
    await c.query('SET LOCAL ROLE ' + role);
    const base = {
      workspaceId: ws,
      channel: 'infographic' as const,
      destination: 'mock-endpoint-A',
      items: [{ id: 'meeting_question:test', confidentiality: 'secret' }],
      actorId: 'test-reader',
      payloadSummary: 'selected-source-digest',
    };
    await c.query("SELECT set_config('app.workspace_id',$1,true)", [ws]);
    const original = await evaluateSingleUseEgress(c, base, undefined, true);
    const proof = { auditId: original.auditId!, reason: '申请验收' };
    expect(
      (await evaluateSingleUseEgress(c, { ...base, destination: 'mock-endpoint-B' }, proof, true)).allowed,
    ).toBe(false);
    await c.query("SELECT set_config('app.workspace_id',$1,true)", [other]);
    expect((await evaluateSingleUseEgress(c, { ...base, workspaceId: other }, proof, true)).allowed).toBe(
      false,
    );
    await c.query("SELECT set_config('app.workspace_id',$1,true)", [ws]);
    expect((await evaluateSingleUseEgress(c, base, proof, true)).decision).toBe('confirmed_allowed');
    expect((await evaluateSingleUseEgress(c, base, proof, true)).decision).toBe('blocked');
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
});
