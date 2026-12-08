import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { it, expect, vi, afterAll, beforeAll } from 'vitest';
import { modelJobDatabase } from '../../helpers/modelJobDatabase.js';
import type { PlanningBundle, DailyFocusItem } from '../../../src/modules/ceo/planning/types.js';
import { registerDailyFocusReport } from '../../../src/routes/v1/dailyFocus.js';

const [home, bank, scope] = Array.from({ length: 3 }, () => randomUUID());
const calls: string[] = [];
let fixture: Awaited<ReturnType<typeof modelJobDatabase>>;
vi.mock('../../../src/db/connection.js', async (orig) => ({
  ...(await orig<object>()),
  getClient: () => fixture.pool.connect(),
}));
vi.mock('../../../src/modules/content-library/model/provider.js', () => ({
  contentModelRouteIdentity: () => ['isolated', 'model'],
  routerLlm: {
    completeWithSystem: async (system: string, prompt: string) => {
      calls.push(prompt);
      return system.includes('单条')
        ? '{"brief":"样本归纳","action":"核对交付","confidence":"high"}'
        : '{"headline":"核对进度","actions":["核对交付"]}';
    },
  },
}));
const app = Fastify();
let current = home;
const entry: DailyFocusItem = {
  id: 'demo',
  sourceKey: 'mn.commitment:demo',
  rank: 1,
  basisVersion: 'demo',
  evidenceDay: null,
  priority: 'P1',
  category: 'follow_up',
  title: '本地样本',
  rationale: '核对进度',
  actionHint: '看回执',
  dependsOnIds: [],
  dependencies: [],
  confidentiality: 'public',
  basisChanged: false,
  basisNotice: null,
};
const send = (ws: string, s?: string) =>
  app.inject({ method: 'POST', url: '/ceo/planning/daily-focus', payload: { workspaceId: ws, scopeId: s } });
beforeAll(async () => {
  fixture = await modelJobDatabase([home, bank]);
  app.addHook('preHandler', async (req) => {
    (req as any).auth = { workspace: { id: current } };
  });
  registerDailyFocusReport(app, async (_ws, s) =>
    s && s !== scope
      ? undefined
      : ({ memberHash: 'fixture', generatedAt: '2026-12-08', dailyFocus: [entry] } as PlanningBundle),
  );
});
afterAll(async () => {
  await app.close();
  await fixture?.close();
});
it('显式生成按当前工作区与范围计费、缓存及回退，真实提供方全程无调用', async () => {
  expect((await send(home)).json()).toMatchObject({ method: 'rule', items: [{ method: 'rule' }] });
  expect(calls).toHaveLength(0);
  expect((await send(bank)).statusCode).toBe(403);
  expect((await send(home, randomUUID())).statusCode).toBe(404);
  await fixture.pool.query(
    `UPDATE workspaces SET settings='{"contentLibraryModelJobs":{"daily_focus":{"enabled":true,"dailyLimit":2}}}' WHERE id=$1`,
    [home],
  );
  for (let i = 0; i < 2; i++)
    expect((await send(home, scope)).json()).toMatchObject({
      schemaVersion: 'ceo.daily_focus.v2',
      method: 'model',
      confidence: 'high',
    });
  expect(calls).toHaveLength(2);
  expect(calls[1]).toContain('样本归纳');
  expect((await send(home)).json()).toMatchObject({
    method: 'fallback',
    confidence: 'low',
    items: [{ method: 'fallback', confidence: 'low' }],
  });
  current = bank;
  expect((await send(bank, scope)).json()).toMatchObject({ method: 'rule' });
  expect(calls).toHaveLength(2);
  const result = await fixture.pool.query(
    "SELECT calls FROM content_model_job_daily WHERE workspace_id=$1 AND job='daily_focus'",
    [home],
  );
  expect(result.rows[0].calls).toBe(2);
});
