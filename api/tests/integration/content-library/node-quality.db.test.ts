import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { modelJobDatabase } from '../../helpers/modelJobDatabase.js';

const ws = randomUUID(), foreign = randomUUID();
let selected = ws;
let fixture: Awaited<ReturnType<typeof modelJobDatabase>>;
vi.mock('../../../src/middleware/auth.js', () => ({ authenticate: async (req: any) => { req.auth = { workspace: { id: selected } }; } }));
vi.mock('../../../src/db/connection.js', async original => ({ ...await original<object>(), getClient: () => fixture.pool.connect() }));
beforeAll(async () => {
  fixture = await modelJobDatabase([ws, foreign]);
  await fixture.pool.query('CREATE VIEW _shared_workspace_ids AS SELECT id FROM workspaces WHERE false');
  await fixture.pool.query(readFileSync('src/db/migrations/050-kernel-registry.sql', 'utf8'));
  for (const m of ['013-storylines.sql', '017-storyline-semantic.sql', '021-dashboard-config.sql', '022-storyline-topics.sql']) {
    await fixture.pool.query(readFileSync('src/modules/content-library/migrations/' + m, 'utf8'));
  }
  await fixture.pool.query(`CREATE TABLE assets(workspace_id uuid,id text,title text,content text,metadata jsonb DEFAULT '{}',
    source_kind text DEFAULT 'discussion',confidentiality text DEFAULT 'public',signal_tier text,
    is_deleted boolean,is_hidden boolean,is_pinned boolean,pinned boolean,PRIMARY KEY(workspace_id,id))`);
});
afterAll(async () => { await fixture?.close(); });

it('工作区公开节点评分失败回退，逐项开关、自愈归档、重拆队列、重放和并发人工固定均有效', async () => {
  const { knowledgeRoutes } = await import('../../../src/modules/content-library/routes/knowledge.js');
  const db = fixture.pool;
  const settings = { contentLibraryModelJobs: { semantic_score: { enabled: true, dailyLimit: 20 }, self_heal: { enabled: true, dailyLimit: 15 } } };
  const body = '团队进行了现场走访，记录每个区域的交接方式，具体渠道存在不同做法。'.repeat(3);
  await db.query("INSERT INTO assets(workspace_id,id,title,content) SELECT $1,id,id,$2 FROM unnest(ARRAY['split','shell','pin','race','secret','doc','bad-json']) id", [ws, body]);
  await db.query("UPDATE assets SET content='# 标题' WHERE id='shell'");
  await db.query("UPDATE assets SET pinned=true WHERE id='pin'");
  await db.query("UPDATE assets SET source_kind='document' WHERE id='doc'");
  await db.query("UPDATE assets SET confidentiality='secret' WHERE id='secret'");
  await db.query("INSERT INTO assets(workspace_id,id,title,content) VALUES ($1,'only-other','越区','仅隔离样本')", [foreign]);
  await db.query("INSERT INTO content_dashboard_config(workspace_id,kind,external_id,data) VALUES ($1,'domain','test',$2)", [ws, { businessValueRubric: '本工作区细则', scoreMode: 'absolute' }]);

  const prompts: string[] = [];
  const app = Fastify();
  await app.register(knowledgeRoutes, {
    llm: {
      complete: async () => { throw Error('unused'); }, completeWithSystem: async (system, prompt) => {
        prompts.push(prompt);
        if (system.includes('五维') && prompt.includes('bad-json')) return 'not-json';
        if (system.includes('五维')) throw Error('mock offline');
        if (prompt.includes('"title":"race"')) await db.query("UPDATE assets SET pinned=true WHERE workspace_id=$1 AND id='race'", [ws]);
        return JSON.stringify({ verdict: 'split_error', reason: '归属不合', suggestedSubject: '待确认主体' });
      }
    }
  });
  const heal = (id: string) => app.inject({ method: 'POST', url: '/quality/discussions/' + id + '/heal' });
  const score = (ids: string[]) => app.inject({ method: 'POST', url: '/quality/scores', payload: { ids } });
  try {
    expect((await heal('shell')).json()).toMatchObject({ status: 'disabled', llmCalls: 0 });
    expect(prompts).toHaveLength(0);
    await db.query('UPDATE workspaces SET settings=$2 WHERE id=$1', [ws, settings]);
    expect((await score(['secret'])).statusCode).toBe(404);
    expect((await score(['only-other'])).statusCode).toBe(404);
    expect((await score(['doc'])).json()).toMatchObject({ llmCalls: 1, scores: [{ source: 'rule' }] });
    expect(prompts[0]).toContain('本工作区细则');
    expect((await score(['bad-json'])).json()).toMatchObject({ llmCalls: 1, scores: [{ source: 'rule' }] });
    expect((await heal('doc')).statusCode).toBe(404);
    expect((await heal('shell')).json()).toMatchObject({ status: 'downgrade', llmCalls: 0 });
    expect((await heal('shell')).json()).toMatchObject({ status: 'downgrade', llmCalls: 0, write: false });
    expect((await heal('pin')).json()).toMatchObject({ status: 'protected', llmCalls: 0 });
    expect((await heal('split')).json()).toMatchObject({ status: 'resplit-queued', write: true });
    expect((await heal('split')).json()).toMatchObject({ status: 'resplit-queued', llmCalls: 0, write: false });
    expect((await app.inject('/quality/resplits')).json()).toEqual([{ id: 'split', subjectHint: '待确认主体' }]);
    expect((await heal('race')).json()).toMatchObject({ status: 'changed', write: false });
    const state = (await db.query("SELECT id,metadata,signal_tier FROM assets WHERE workspace_id=$1 ORDER BY id", [ws])).rows;
    expect(state.find(r => r.id === 'race')?.metadata).toEqual({});
    expect(state.find(r => r.id === 'shell')).toMatchObject({ signal_tier: 'low', metadata: { qualityReview: { archivedBySelfHeal: true } } });
    selected = foreign;
    expect((await heal('split')).statusCode).toBe(404);
    expect((await app.inject('/quality/resplits')).json()).toEqual([]);
  } finally { selected = ws; await app.close(); }
});

it('周期任务只扫描启用的工作区，完成的低分节点再次执行不会重复归档', async () => {
  const { runSelfHealPass } = await import('../../../src/modules/content-library/quality/scheduler.js');
  const db = fixture.pool;
  await db.query(readFileSync('src/modules/content-library/migrations/028-content-pipeline-runs.sql','utf8'));
  const scheduledWs = randomUUID();
  await db.query("UPDATE workspaces SET settings='{}'");
  await db.query("INSERT INTO workspaces(id,settings) VALUES ($1,$2)", [scheduledWs, { contentLibraryModelJobs: { self_heal: { enabled: true, dailyLimit: 4 } } }]);
  await db.query("INSERT INTO assets(workspace_id,id,title,content) VALUES ($1,'periodic','记录','# 标题'),($2,'foreign-periodic','记录','# 标题')", [scheduledWs, foreign]);
  const never = { complete: async () => { throw Error('unexpected'); }, completeWithSystem: async () => { throw Error('unexpected'); } };
  expect(await runSelfHealPass(db, never)).toMatchObject({ workspaces: 1, changed: 1, llmCalls: 0, errors: 0 });
  expect(await runSelfHealPass(db, never)).toMatchObject({ workspaces: 1, changed: 0, llmCalls: 0, errors: 0 });
  const receipts=(await db.query("SELECT workspace_id,status,counts FROM content_pipeline_runs WHERE task='self_heal' ORDER BY started_at")).rows;
  expect(receipts).toEqual([1,0].map(changed=>({workspace_id:scheduledWs,status:'succeeded',counts:{changed,errors:0,llmCalls:0}})));
  expect((await db.query("SELECT metadata FROM assets WHERE id='foreign-periodic'")).rows[0].metadata).toEqual({});
});

it('B2 只保存有原文引述的缺项、复评后恢复有效层级，并保留已有人工内容与审计', async () => {
  const { knowledgeRoutes } = await import('../../../src/modules/content-library/routes/knowledge.js');
  const db = fixture.pool;
  const owner = randomUUID();
  const body = '试点区域已完成第一轮审批，新增额度为500万元。'.repeat(4);
  await db.query('INSERT INTO workspaces(id,settings) VALUES ($1,$2)', [owner, {
    contentLibraryModelJobs: {
      semantic_score: { enabled: true, dailyLimit: 2 }, self_heal: { enabled: true, dailyLimit: 2 }
    }
  }]);
  await db.query("INSERT INTO assets(workspace_id,id,title,content,signal_tier,metadata) VALUES ($1,'enrich','审批','' || $2::text,'low',$3)",
    [owner, body, { enrichment: { expertView: { confirmed: '专家人工意见' } } }]);
  const prompts: string[] = [];
  const app = Fastify();
  await app.register(knowledgeRoutes, {
    llm: {
      complete: async () => '', completeWithSystem: async (system, prompt) => {
        prompts.push(prompt);
        if (system.includes('五维')) {
          const hasEvidence = !!JSON.parse(prompt).nodes[0].evidence;
          const value = hasEvidence ? 0.9 : 0.2;
          return JSON.stringify({ scores: [{ id: 'enrich', dims: Object.fromEntries(['决策性', '信息密度', '张力', '业务价值', '时效'].map(k => [k, value])), reasons: ['原文给出了额度'] }] });
        }
        if (system.includes('诊断低分')) return JSON.stringify({ verdict: 'under_enriched', reason: '应补充额度依据', weakDims: ['factCheck', 'expertView'] });
        return JSON.stringify({ fields: { factCheck: [{ quote: '新增额度为500万元', finding: '额度有原文支持' }, { quote: '不在正文' }], expertView: [{ quote: '新增额度为500万元' }] } });
      }
    }
  });
  selected = owner;
  try {
    const heal = () => app.inject({ method: 'POST', url: '/quality/discussions/enrich/heal' });
    expect((await heal()).json()).toMatchObject({ status: 'enriched-pass', llmCalls: 4, review: { rounds: 1, score: { tier: 'high' } } });
    expect((await heal()).json()).toMatchObject({ status: 'enriched-pass', llmCalls: 0, write: false });
    const review = (await app.inject('/quality/discussions/enrich')).json();
    expect(review).toMatchObject({ id: 'enrich', signalTier: 'high', review: { action: 'enriched-pass', audit: [{ round: 1, score5: 4.5 }] } });
    expect(review.review.enrichment).toEqual({ factCheck: [{ quote: '新增额度为500万元', finding: '额度有原文支持' }] });
    const stored = (await db.query("SELECT metadata FROM assets WHERE workspace_id=$1 AND id='enrich'", [owner])).rows[0];
    expect(stored.metadata.enrichment.expertView.confirmed).toBe('专家人工意见');
    expect(prompts).toHaveLength(4);
    expect((await db.query('SELECT job,calls FROM content_model_job_daily WHERE workspace_id=$1 ORDER BY job', [owner])).rows)
      .toEqual([{ job: 'self_heal', calls: 2 }, { job: 'semantic_score', calls: 2 }]);
  } finally { selected = ws; await app.close(); }
});
