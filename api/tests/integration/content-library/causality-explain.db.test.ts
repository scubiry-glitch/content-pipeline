import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { ingestTopicLineage } from '../../../src/modules/content-library/storylines/repository.js';
import type { LLMAdapter } from '../../../src/modules/content-library/types.js';

import { modelJobDatabase } from '../../helpers/modelJobDatabase.js';
let jobDb: Awaited<ReturnType<typeof modelJobDatabase>>;
const workspaceIds = [randomUUID(), randomUUID()];
let currentWs = '';
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (req: any) => { req.auth = { workspace: { id: currentWs } }; },
}));
vi.mock('../../../src/db/connection.js', async importOriginal => ({
  ...await importOriginal<object>(),
  getClient: () => jobDb.pool.connect(),
}));

beforeEach(async () => {
  jobDb = await modelJobDatabase(workspaceIds);
  await jobDb.pool.query('CREATE VIEW _shared_workspace_ids AS SELECT id FROM workspaces WHERE false');
  await jobDb.pool.query(readFileSync('src/db/migrations/050-kernel-registry.sql', 'utf8'));
  for (const migration of ['013-storylines.sql', '015-storyline-explanations.sql', '017-storyline-semantic.sql',
    '021-dashboard-config.sql', '022-storyline-topics.sql']) {
    await jobDb.pool.query(readFileSync('src/modules/content-library/migrations/' + migration, 'utf8'));
  }
  await jobDb.pool.query(`CREATE TABLE assets(workspace_id uuid,id text,title text,confidentiality text,is_deleted boolean,is_hidden boolean);
    CREATE TABLE v_question_ledger(workspace_id uuid,id uuid,text text);
    CREATE VIEW v_mn_meeting AS SELECT NULL::uuid id, NULL::uuid workspace_id, NULL::text title WHERE false;
    CREATE VIEW v_decision_lineage AS SELECT NULL::uuid id, NULL::uuid workspace_id, NULL::text title, NULL::text rationale WHERE false`);
});
afterEach(async () => { await jobDb?.close(); });

it('机制解释：首次调用 1 次 LLM 并缓存；成员不变 0 次；成员变化重算；坏输出不缓存；域图读缓存不调 LLM', async () => {
  const { knowledgeRoutes } = await import('../../../src/modules/content-library/routes/knowledge.js');
  const db = jobDb.pool;
  const [workspaceId, otherWorkspaceId] = workspaceIds;
  currentWs = workspaceId;
  const scopeId = randomUUID();
  const [m1, m2, m3] = [randomUUID(), randomUUID(), randomUUID()];
  const chain = [
    { meeting_id: m1, role: 'birth', at: '2026-10-01T00:00:00.000Z' },
    { meeting_id: m2, role: 'mention', at: '2026-10-15T00:00:00.000Z' },
  ];
  const topic = (c: any[]) => ({ topic: '渠道定价', birthMeetingId: m1, healthState: 'alive' as const, lastActiveAt: c.at(-1).at, chain: c, mentionCount: c.length });
  await ingestTopicLineage(db, { workspaceId, scopeId, topics: [topic(chain)] });
  const { rows: [line] } = await db.query(`SELECT id::text FROM content_storylines WHERE workspace_id=$1 AND scope_id=$2`, [workspaceId, scopeId]);

  let calls = 0;
  let output = '';
  const llm: LLMAdapter = {
    complete: async () => { throw new Error('unused'); },
    completeWithSystem: async (_s, user) => { calls++; return output || user; },
  };
  const app = Fastify();
  await app.register(knowledgeRoutes, { llm });
  const explain = async () => (await app.inject({ method: 'POST', url: `/storylines/${line.id}/causality/explain` })).json();

  expect(await explain()).toMatchObject({status:'disabled',llmCalls:0});
  expect(calls).toBe(0);
  await jobDb.pool.query("UPDATE workspaces SET settings=$2 WHERE id=$1",
    [workspaceId,{contentLibraryModelJobs:{causality:{enabled:true,dailyLimit:10}}}]);
  output = 'not json';
  const bad = await explain();
  expect(bad.status).toBe('failed');
  expect(calls).toBe(1);

  const ids = (await app.inject({ method: 'GET', url: `/storylines/${line.id}/causality` })).json().edges[0];
  output = JSON.stringify({ edges: [{ from: ids.from, to: ids.to, mechanism: '首次未决，两周后再提', confidence: 0.6 }] });
  const first = await explain();
  expect(first).toMatchObject({ status: 'generated', llmCalls: 1 });
  expect(first.edges[0].mechanism).toBe('首次未决，两周后再提');
  expect(calls).toBe(2);

  const again = await explain();
  expect(again).toMatchObject({ status: 'cached', llmCalls: 0, memberHash: first.memberHash });
  expect(calls).toBe(2);

  const graph = (await app.inject({ method: 'GET', url: `/causality/domain/graph?scopeId=${scopeId}` })).json();
  expect(graph.nodes).toEqual([expect.objectContaining({ id: line.id, edges: 1, explainedEdges: 1 })]);
  expect(calls).toBe(2);

  await ingestTopicLineage(db, { workspaceId, scopeId, topics: [topic([...chain, { meeting_id: m3, role: 'mention', at: '2026-11-01T00:00:00.000Z' }])] });
  output = '{"edges":[]}';
  const changed = await explain();
  expect(changed.status).toBe('generated');
  expect(changed.memberHash).not.toBe(first.memberHash);
  expect(calls).toBe(3);

  // 另一个工作区看不到这条线
  currentWs = otherWorkspaceId;
  expect((await app.inject({ method: 'POST', url: `/storylines/${line.id}/causality/explain` })).statusCode).toBe(404);
  expect(calls).toBe(3);
  await app.close();
});

it('新来源按种类和工作区解析，重放不调模型，文档收紧密级后旧解释立即失效', async () => {
  const { knowledgeRoutes } = await import('../../../src/modules/content-library/routes/knowledge.js');
  const db = jobDb.pool;
  const [ws, other] = workspaceIds;
  currentWs = ws;
  const id = randomUUID();
  const line = (await db.query("INSERT INTO content_storylines(workspace_id,topic_key,label) VALUES ($1,'types','证据') RETURNING id", [ws])).rows[0].id;
  for (const [kind, at] of [['document','2026-02-01'],['meeting_question','2026-03-01'],['discussion','2026-04-01']]) {
    const event = kind === 'discussion' ? { title: '讨论阶段回顾', confidentiality: 'public' } : {};
    await db.query(`INSERT INTO content_storyline_members(workspace_id,storyline_id,ordinal,source_kind,source_id,role,at,event)
      VALUES ($1,$2,1,$3,$4,'evidence',$5,$6)`, [ws,line,kind,id,at,event]);
  }
  await db.query("INSERT INTO assets VALUES ($1,$3,'公开文档标题','public',false,false),($2,$3,'越区文档','public',false,false)", [ws,other,id]);
  await db.query("INSERT INTO v_question_ledger VALUES ($1,$2,'本区问题')", [ws,id]);
  await db.query("UPDATE workspaces SET settings=$2 WHERE id=$1", [ws,{contentLibraryModelJobs:{causality:{enabled:true,dailyLimit:3}}}]);
  const prompts: string[] = [];
  const app = Fastify();
  await app.register(knowledgeRoutes, { llm: {
    complete: async () => { throw Error('unused'); },
    completeWithSystem: async (_system, prompt) => { prompts.push(prompt); return '{"edges":[]}'; },
  }});
  try {
    const explain = async () => (await app.inject({ method:'POST', url:'/storylines/' + line + '/causality/explain' })).json();
    const first = await explain();
    expect(first.status).toBe('generated');
    expect(prompts[0]).toContain('公开文档标题');
    expect(prompts[0]).toContain('本区问题');
    expect(prompts[0]).toContain('讨论阶段回顾');
    expect(prompts[0]).not.toContain('越区文档');
    expect(await explain()).toMatchObject({status:'cached',llmCalls:0});
    await db.query("UPDATE assets SET confidentiality='secret' WHERE workspace_id=$1 AND id=$2",[ws,id]);
    const changed = await explain();
    expect(changed.memberHash).not.toBe(first.memberHash);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).not.toContain('公开文档标题');
  } finally { await app.close(); }
});

it('同一工作区、范围和主体的线间因果使用类型化公共成员，模拟模型缓存空结果并只对变化主体重算', async () => {
  const { knowledgeRoutes } = await import('../../../src/modules/content-library/routes/knowledge.js');
  const { createEntry } = await import('../../../src/kernel/registry/index.js');
  const db = jobDb.pool;
  const [ws, other] = workspaceIds;
  const scope = randomUUID();
  const subject = (await createEntry(db,ws,{name:'银行',kind:'entity',role:'subject',state:'confirmed'})).id;
  const lines: string[] = [];
  for (const n of [0,1,2]) {
    const topic = await createEntry(db,ws,{name:'议题'+n,kind:'topic',state:'confirmed'});
    await db.query("INSERT INTO content_dashboard_config VALUES ($1,'route',$2,$3,$4,$5)",[ws,String(n),{goal:'目标'+n},topic.id,subject]);
    const line = (await db.query("INSERT INTO content_storylines(workspace_id,scope_id,topic_key,label,topic_id) VALUES ($1,$2,$3,$3,$4) RETURNING id",
      [ws,scope,'线'+n,topic.id])).rows[0].id;
    lines.push(line);
    await db.query(`INSERT INTO content_storyline_members(workspace_id,storyline_id,ordinal,source_kind,source_id,role,at,event)
      VALUES ($1,$2,1,$3,'same','evidence','2026-02-01','{}')`,[ws,line,n===2?'discussion':'document']);
  }
  currentWs=ws;
  let calls=0;
  let response='{"edges":[]}';
  const app=Fastify();
  await app.register(knowledgeRoutes,{llm:{complete:async()=>{throw Error('unused');},completeWithSystem:async()=>{calls++;return response;}}});
  const url='/causality/subjects/'+subject;
  const get=()=>app.inject({method:'GET',url:url+'?scopeId='+scope});
  const post=()=>app.inject({method:'POST',url:url+'/explain?scopeId='+scope});
  try {
    expect((await get()).json()).toMatchObject({status:'not_cached',llmCalls:0});
    expect((await post()).json()).toMatchObject({status:'disabled',llmCalls:0});
    await db.query('UPDATE workspaces SET settings=$2 WHERE id=$1',[ws,{contentLibraryModelJobs:{causality:{enabled:true,dailyLimit:3}}}]);
    const empty=(await post()).json();
    expect(empty).toMatchObject({status:'generated',causal:[],llmCalls:1});
    expect(empty.crossMembership).toHaveLength(1);
    expect(empty.crossMembership[0].nodes).toEqual([{kind:'document',id:'same'}]);
    const membershipUrl = '/causality/domain/memberships?scopeId=' + scope;
    expect((await app.inject(membershipUrl)).json()).toEqual(empty.crossMembership);
    expect((await get()).json()).toMatchObject({status:'cached',causal:[],llmCalls:0});
    expect((await post()).json()).toMatchObject({status:'cached',llmCalls:0});
    expect(calls).toBe(1);
    await db.query("UPDATE content_storyline_members SET at='2026-03-01' WHERE storyline_id=$1",[lines[0]]);
    expect((await get()).json().status).toBe('not_cached');
    const edge={from:lines[0],to:lines[1],type:'赋能',mechanism:'前置成果支持执行'};
    response=JSON.stringify({edges:[edge,edge,{...edge,to:lines[0]},{...edge,to:randomUUID()},{...edge,type:'未定义'}]});
    const changed=(await post()).json();
    expect(changed.causal).toEqual([edge]);
    expect(changed.memberHash).not.toBe(empty.memberHash);
    expect((await get()).json().causal).toEqual([edge]);
    expect(calls).toBe(2);
    expect((await app.inject({method:'POST',url:url+'/explain?scopeId='+randomUUID()})).json().status).toBe('insufficient');
    currentWs=other;
    expect((await app.inject(membershipUrl)).json()).toEqual([]);
    expect((await get()).statusCode).toBe(404);
    expect((await post()).statusCode).toBe(404);
    expect(calls).toBe(2);
  } finally {await app.close();}
});
