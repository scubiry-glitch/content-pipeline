import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { beforeAll, afterAll, it, expect, vi } from 'vitest';
import { workspaceTestDatabase } from '../../helpers/workspaceTestDatabase.js';
import { generatePlanningFromLedger } from '../../../src/modules/ceo/planning/generator.js';
import { registerDailyPush } from '../../../src/routes/v1/dailyPush.js';
vi.mock('../../../src/kernel/index.js', async (orig) => ({
  ...(await orig<object>()),
  publish: vi.fn(async () => {}),
}));
const [home, bank, scope] = Array.from({ length: 3 }, () => randomUUID());
const endpoint = (id: string) => ({ webhookUrl: 'https://example.test/private-receiver/' + id });
const routes = { once: endpoint('A'), env: endpoint('B'), report: endpoint('C'), base: endpoint('D') },
  other = endpoint('E');
const app = Fastify(),
  sent: string[] = [];
let current = home,
  role = 'owner',
  secret = false,
  reject = false,
  fixture: Awaited<ReturnType<typeof workspaceTestDatabase>>;
const bundle = generatePlanningFromLedger({
  nowIso: '2026-12-08T03:00:00Z',
  commitments: [],
  decisions: [],
  assumptions: [],
  attention: [],
  agenda: [],
});
beforeAll(async () => {
  fixture = await workspaceTestDatabase([home, bank]);
  await fixture.pool.query('ALTER TABLE workspaces ADD COLUMN updated_at timestamptz');
  const ddl = readFileSync('src/db/migrations/049-confidentiality-and-egress-audit.sql', 'utf8');
  await fixture.pool.query(
    ddl.slice(
      ddl.indexOf('CREATE TABLE IF NOT EXISTS kernel_egress_audit'),
      ddl.indexOf(');', ddl.indexOf('CREATE TABLE IF NOT EXISTS kernel_egress_audit')) + 2,
    ),
  );
  await fixture.pool.query(`UPDATE workspaces SET settings='{"unrelated":true}'`);
  vi.stubEnv('CEO_DAILY_PUSH_BINDINGS', JSON.stringify({ [home]: routes, [bank]: { bank: other } }));
  vi.stubEnv('CEO_FEISHU_DAILY_WEBHOOK_URL', routes.env.webhookUrl);
  vi.stubEnv('CEO_FEISHU_DAILY_CHAT_ID', '');
  app.addHook('preHandler', async (req) => {
    (req as any).auth = { user: { id: 'tester' }, workspace: { id: current, role } };
  });
  registerDailyPush(
    app,
    fixture.pool,
    async (_ws, s) =>
      s && s !== scope
        ? undefined
        : {
            ...bundle,
            weeklyReview: {
              ...bundle.weeklyReview,
              egressItems: secret ? [{ id: 'protected', confidentiality: 'secret' }] : [],
            },
          },
    async (url, opts) => {
      sent.push(String(url));
      expect(opts?.redirect).toBe('error');
      expect(JSON.parse(String(opts?.body))).toHaveProperty('card');
      return new Response(JSON.stringify({ code: reject ? 123 : 0 }));
    },
  );
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await app.close();
  await fixture?.close();
});
const settings = (ws: string) => '/ceo/planning/push/settings?workspaceId=' + ws;
const push = (extra = {}) =>
  app.inject({
    method: 'POST',
    url: '/ceo/planning/push/feishu',
    payload: { workspaceId: current, scopeId: scope, dryRun: false, ...extra },
  });
it('设置只存两项引用，外区、只读成员和未绑定值均无法写入', async () => {
  current = home;
  role = 'member';
  const refs = { overrideRef: 'report', defaultRef: 'base' };
  const put = (ws: string, data: object) => app.inject({ method: 'PUT', url: settings(ws), payload: data });
  expect((await put(home, refs)).statusCode).toBe(403);
  role = 'owner';
  expect((await put(bank, refs)).statusCode).toBe(403);
  expect((await put(home, { ...refs, overrideRef: 'bank' })).statusCode).toBe(422);
  expect((await put(home, { ...refs, defaultRef: other.webhookUrl })).statusCode).toBe(400);
  const saved = await put(home, refs);
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.body).not.toContain('private-receiver');
  expect(saved.json().effective).toEqual({ ref: 'env', source: 'environment' });
  expect(
    (await fixture.pool.query('SELECT settings FROM workspaces WHERE id=$1', [home])).rows[0].settings,
  ).toEqual({ unrelated: true, ceoDailyPush: refs });
});
it('四级优先顺序通过真实路由发送至模拟端；未知显式目标与外区范围零发送', async () => {
  current = home;
  role = 'owner';
  sent.length = 0;
  const set = (overrideRef: string | null) =>
    app.inject({ method: 'PUT', url: settings(home), payload: { overrideRef, defaultRef: 'base' } });
  await set('report');
  vi.stubEnv('CEO_FEISHU_DAILY_WEBHOOK_URL', routes.env.webhookUrl);
  expect((await push({ destinationRef: 'once' })).json().destinationSource).toBe('explicit');
  expect((await push()).json().destinationSource).toBe('environment');
  vi.stubEnv('CEO_FEISHU_DAILY_WEBHOOK_URL', other.webhookUrl);
  expect((await push()).json().destinationSource).toBe('override');
  await set(null);
  expect((await push()).json().destinationSource).toBe('default');
  expect((await push({ destinationRef: 'bank' })).statusCode).toBe(422);
  expect((await push({ webhookUrl: other.webhookUrl })).statusCode).toBe(422);
  expect((await push({ scopeId: randomUUID() })).statusCode).toBe(404);
  expect((await push({ expectedRef: 'env' })).statusCode).toBe(409);
  expect(sent).toEqual([routes.once, routes.env, routes.report, routes.base].map((x) => x.webhookUrl));
  current = bank;
  expect((await app.inject({ url: settings(home) })).statusCode).toBe(403);
  vi.stubEnv('CEO_FEISHU_DAILY_WEBHOOK_URL', routes.env.webhookUrl);
  expect((await push()).statusCode).toBe(409);
  expect((await push({ destinationRef: 'env' })).statusCode).toBe(422);
  expect(sent).toHaveLength(4);
});
it('商密拦截后可对同一份内容和地址确认；响应、设置、审计均无明文地址，服务端拒收有独立结果', async () => {
  current = home;
  secret = true;
  sent.length = 0;
  const blocked = await push({ destinationRef: 'base' });
  expect(blocked.statusCode, blocked.body).toBe(403);
  expect(sent).toHaveLength(0);
  const confirmed = {
    humanConfirmed: true,
    confirmationHash: blocked.json().gate.payloadHash,
    confirmationReason: '隔离验收',
  };
  expect((await push({ ...confirmed, destinationRef: 'once' })).statusCode).toBe(409);
  const ok = await push({ ...confirmed, destinationRef: 'base' });
  expect(ok.json()).toMatchObject({ delivered: true, destination: 'feishu:base' });
  expect(sent).toHaveLength(1);
  expect(ok.body).not.toContain('private-receiver');
  const audit = await fixture.pool.query(
    "SELECT destination,decision FROM kernel_egress_audit WHERE workspace_id=$1 AND highest_confidentiality='secret' ORDER BY created_at",
    [home],
  );
  expect(audit.rows).toEqual([
    { destination: 'feishu:base', decision: 'blocked' },
    { destination: 'feishu:base', decision: 'confirmed_allowed' },
  ]);
  secret = false;
  reject = true;
  expect((await push({ destinationRef: 'once' })).statusCode).toBe(502);
});


it('原设置与绑定引用交替或并发保存时各自保留，主线接口仍可使用已有地址', async () => {
  current = home;
  role = 'owner';
  const direct = '/ceo/planning/push/settings';
  const refs = { overrideRef: 'report', defaultRef: 'base' };
  const url = 'https://example.test/direct/team';
  const put = (path: string, payload: object) => app.inject({ method: 'PUT', url: path, payload });

  const [directSave, boundSave] = await Promise.all([
    put(direct, { webhookUrl: url, chatId: null, enabled: true }),
    put(settings(home), refs),
  ]);
  expect(directSave.statusCode).toBe(200);
  expect(boundSave.statusCode).toBe(200);
  expect((await put(direct, { enabled: false })).statusCode).toBe(200);
  expect((await app.inject({ url: direct })).json()).toMatchObject({
    source: 'workspace_setting', enabled: false, hasWorkspaceWebhook: true,
  });
  expect((await app.inject({ url: settings(home) })).json()).toMatchObject(refs);
  expect((await put(settings(home), { ...refs, overrideRef: null })).statusCode).toBe(200);
  const saved = (await fixture.pool.query('SELECT settings FROM workspaces WHERE id=$1', [home])).rows[0].settings;
  expect(saved).toMatchObject({
    unrelated: true,
    ceoDailyPush: { webhookUrl: url, enabled: false, overrideRef: null, defaultRef: 'base' },
  });
  expect((await app.inject({ url: settings(home) })).body).not.toContain(url);
  expect((await app.inject({ url: direct })).body).not.toContain(url);
});
