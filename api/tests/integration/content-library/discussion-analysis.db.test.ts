import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { knowledgeRoutes } from '../../../src/modules/content-library/routes/knowledge.js';
import { runDiscussionPass } from '../../../src/modules/content-library/discussions/scheduler.js';
const ws = randomUUID(),
  other = randomUUID(),
  scope = randomUUID(),
  outside = randomUUID(),
  app = Fastify();
let fixture: Awaited<ReturnType<typeof routingTestDatabase>>;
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
  withWorkspaceTx: async (id: string, fn: Function) => {
    const c = await fixture.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SET LOCAL app.workspace_id='" + id + "'");
      const r = await fn(c);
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
const complete = vi.fn(async (_s: string, prompt: string) => {
  const { evidence } = JSON.parse(prompt);
  const ref = (field: string) => evidence.find((e: any) => e.field === field).id;
  return JSON.stringify({
    score5: 4.1,
    summary: '试点范围已明确，负责人待确认',
    summaryRefs: [ref('摘要')],
    decisions: [ref('决策')],
    goals: [ref('目标')],
    agreements: [],
    divergences: [],
  });
});
const provider = { complete: vi.fn(), completeWithSystem: complete };
const call = (method: 'GET' | 'POST', id = 'disc', query = '?workspaceId=' + ws + '&scopeId=' + scope) =>
  app.inject({ method, url: '/discussions/' + id + '/evidence-analysis' + query });
const policy = (enabled: boolean, limit: number) =>
  fixture.pool.query('UPDATE workspaces SET settings=$2 WHERE id=$1', [
    ws,
    { contentLibraryModelJobs: { discussion_analysis: { enabled, dailyLimit: limit } } },
  ]);
beforeAll(async () => {
  fixture = await routingTestDatabase([ws, other]);
  const db = fixture.pool;
  await db.query(
    'CREATE TABLE mn_scopes(id uuid,workspace_id uuid); ALTER TABLE assets ADD COLUMN content text',
  );
  await db.query('INSERT INTO mn_scopes VALUES ($1,$2),($3,$4)', [scope, ws, outside, other]);
  await db.query(readFileSync('src/modules/content-library/migrations/023-model-jobs.sql', 'utf8'));
  const discussion = {
    scopeId: scope,
    summary: '质检项目尚未决定扩容。双方不同意立即上线。',
    decisions: [{ content: '批准小范围试点' }],
    goal: { goal: '在本周验收' },
    timeline: [{ date: '2026-06-01', newDecisions: [{ content: '保留抽查' }] }],
  };
  for (const [id, conf, d] of [
    ['disc', 'public', discussion],
    ['dm', 'public', { ...discussion, isDM: true }],
    ['archive', 'public', { ...discussion, archivedBySelfHeal: true }],
    ['secret', 'secret', discussion],
    ['empty', 'public', { scopeId: scope }],
  ] as const) {
    await db.query(
      "INSERT INTO assets(workspace_id,id,title,source_kind,signal_tier,confidentiality,metadata,content) VALUES ($1,$2,'质检项目进度','discussion','high',$3,$4,'RAW-PRIVATE-CONTENT')",
      [ws, id, conf, { discussion: d }],
    );
  }
  for (const [id, security, state, sc, w] of [
    ['ok', 'public', 'cited', scope, ws],
    ['held', 'internal', 'cited', scope, ws],
    ['pending', 'public', 'pending', scope, ws],
    ['elsewhere', 'public', 'cited', outside, ws],
    ['foreign', 'public', 'cited', scope, other],
  ]) {
    await db.query(
      "INSERT INTO assets(workspace_id,id,title,source_kind,confidentiality,metadata) VALUES ($1,$2,$3,'document',$4,$5)",
      [w, id, '质检项目 ' + id, security, { scopeId: sc }],
    );
    await db.query('INSERT INTO content_document_candidates VALUES ($1,$2,$3)', [w, id, state]);
  }
  await app.register(knowledgeRoutes, { llm: provider });
});
afterAll(async () => {
  await app.close();
  await fixture?.close();
});
it('读取仅使用整理过的节点，保留否定和出处，关联文档遵守范围、密级和候选状态', async () => {
  const result = await call('GET');
  expect(result.statusCode, result.body).toBe(200);
  const data = result.json();
  expect(data.jobStatus).toBe('evidence');
  expect(data.decisions).toEqual(['批准小范围试点', '保留抽查']);
  expect(data.goals).toContain('在本周验收');
  expect(data.consensusMap.agreements).toEqual([]);
  expect(data.consensusMap.divergences.join('')).toContain('不同意');
  expect(data.relatedDocuments.map((d: any) => d.id)).toEqual(['ok']);
  expect(result.body).not.toContain('RAW-PRIVATE');
  for (const id of ['ok', 'dm', 'archive', 'secret', 'missing'])
    expect((await call('POST', id)).statusCode).toBe(404);
  expect((await call('POST', 'disc', '?workspaceId=' + other)).statusCode).toBe(403);
  expect((await call('GET', 'disc', '?scopeId=' + outside)).statusCode).toBe(404);
  expect((await call('POST', 'empty')).json().jobStatus).toBe('empty');
  expect(complete).not.toHaveBeenCalled();
  expect((await fixture.pool.query('SELECT * FROM content_model_job_daily')).rows).toHaveLength(0);
  expect((await call('POST')).json().jobStatus).toBe('disabled');
});
it('显式深挖校验引用，重复请求零调用，配额和在途撤回生效', async () => {
  await policy(true, 3);
  complete.mockResolvedValueOnce(
    JSON.stringify({
      score5: 4,
      summary: '无来源',
      summaryRefs: [999],
      decisions: [],
      goals: [],
      agreements: [],
      divergences: [],
    }),
  );
  expect((await call('POST')).json().jobStatus).toBe('failed');
  const generated = (await call('POST')).json();
  expect(generated).toMatchObject({
    jobStatus: 'generated',
    modelCalls: 1,
    score5: 4.1,
    decisions: ['批准小范围试点'],
  });
  expect(complete.mock.calls.every(([, prompt]) => !prompt.includes('RAW-PRIVATE'))).toBe(true);
  expect((await call('GET')).json().jobStatus).toBe('cached');
  expect((await call('POST')).json().modelCalls).toBe(0);
  await fixture.pool.query(
    "UPDATE assets SET metadata=jsonb_set(metadata,'{discussion,summary}',to_jsonb('新的节点摘要'::text)) WHERE workspace_id=$1 AND id='disc'",
    [ws],
  );
  expect((await call('GET')).json().jobStatus).toBe('evidence');
  complete.mockImplementationOnce(async () => {
    await fixture.pool.query("UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id='disc'", [ws]);
    return JSON.stringify({
      score5: 4,
      summary: '旧证据',
      summaryRefs: [1],
      decisions: [],
      goals: [],
      agreements: [],
      divergences: [],
    });
  });
  expect((await call('POST')).statusCode).toBe(404);
  await fixture.pool.query(
    "UPDATE assets SET is_hidden=false,metadata=jsonb_set(metadata,'{discussion,summary}',to_jsonb('再更新'::text)) WHERE workspace_id=$1 AND id='disc'",
    [ws],
  );
  expect((await call('POST')).json().jobStatus).toBe('limited');
  expect(complete).toHaveBeenCalledTimes(3);
});
it('周期任务仅处理已开启工作区的关键讨论，重放不再调用模型', async () => {
  await policy(false, 10);
  expect((await runDiscussionPass(fixture.pool, provider)).workspaces).toBe(0);
  await policy(true, 10);
  const r = await runDiscussionPass(fixture.pool, provider);
  expect(r.calls).toBe(1);
  expect((await runDiscussionPass(fixture.pool, provider)).calls).toBe(0);
});
