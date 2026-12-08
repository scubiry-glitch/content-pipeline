import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { PoolClient } from 'pg';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { getClient } from '../../../src/db/connection.js';
import { createEntry, mergeEntries, undoMerge } from '../../../src/kernel/registry/index.js';
import { ingestTopicLineage } from '../../../src/modules/content-library/storylines/repository.js';
import type { TopicLineageInput } from '../../../src/modules/content-library/storylines/engine.js';

const migration = (name:string) => readFileSync('src/modules/content-library/migrations/'+name,'utf8');
let db:PoolClient;
let selected: string | null = null;
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (req:any) => { req.auth = {workspace:selected && {id:selected}}; },
}));
vi.mock('../../../src/kernel/workspace/index.js', async (original) => ({
  ...await original<object>(), withWorkspaceTx: async (_ws:string, fn:(client:PoolClient)=>Promise<unknown>) => fn(db),
}));
const ws=randomUUID(), foreign=randomUUID(), shared=randomUUID();
const old:TopicLineageInput = {topic:'历史问题',chain:[{meeting_id:randomUUID(),role:'birth',at:'2025-02-01'}],
  birthMeetingId:null,healthState:'alive',lastActiveAt:null,mentionCount:1};
beforeEach(async()=>{
  db=await getClient();
  await db.query('BEGIN');
  const schema='a21_'+randomUUID().replaceAll('-','');
  await db.query('CREATE SCHEMA '+schema);
  await db.query('SET LOCAL search_path='+schema+',pg_catalog');
  await db.query('CREATE TABLE workspaces(id uuid PRIMARY KEY, is_shared boolean NOT NULL); CREATE VIEW _shared_workspace_ids AS SELECT id FROM workspaces WHERE is_shared');
  await db.query('INSERT INTO workspaces VALUES ($1,false),($2,false),($3,true)',[ws,foreign,shared]);
  await db.query(readFileSync('src/db/migrations/050-kernel-registry.sql','utf8'));
  await db.query(migration('013-storylines.sql'));
  await db.query(migration('017-storyline-semantic.sql'));
  await db.query("SELECT set_config('app.workspace_id',$1,true)",[ws]);
  await ingestTopicLineage(db,{workspaceId:ws,scopeId:null,topics:[old]});
});
afterEach(async()=>{await db.query('ROLLBACK');db.release();});

it('迁移重跑后旧视图所有列逐行相同，三类成员可写可读且重放不重复',async()=>{
  const before=(await db.query('SELECT * FROM v_content_storyline_lineage')).rows;
  const ddl=migration('022-storyline-topics.sql');
  await db.query(ddl);await db.query(ddl);
  expect((await db.query('SELECT * FROM v_content_storyline_lineage')).rows).toEqual(before);
  const { readStorylineEvidence }=await import('../../../src/modules/content-library/storylines/topics.js');
  const evidenceMembers: NonNullable<TopicLineageInput['extraMembers']> = [];
  for (const kind of ['discussion', 'document'] as const) {
    evidenceMembers.push({ sourceKind:kind, sourceId:'same', role:'evidence', decisionId:null, at:null,
      pinned:false, event:{ref:'same'} });
  }
  for (const sourceId of ['Q1','Q2']) {
    evidenceMembers.push({ sourceKind:'meeting_question', sourceId, role:'question', decisionId:null, at:null,
      pinned:false, event:{meeting_id:old.chain[0].meeting_id} });
  }
  for (let n=0;n<2;n++) {
    await ingestTopicLineage(db,{workspaceId:ws,scopeId:null,topics:[{...old,extraMembers:evidenceMembers}]});
  }
  const id=before[0].id;
  const evidence=await readStorylineEvidence(db,ws,id);
  expect(evidence?.topicId).toBeNull();
  expect(evidence?.members.map(m=>m.sourceKind).sort()).toEqual(['discussion','document','meeting','meeting_question','meeting_question']);
  expect(evidence?.members.filter(m=>m.sourceKind==='meeting_question').map(m=>m.sourceId).sort()).toEqual(['Q1','Q2']);
  expect((await db.query('SELECT lineage_chain FROM v_content_storyline_lineage')).rows[0].lineage_chain).toEqual(old.chain);
  expect(await readStorylineEvidence(db,foreign,id)).toBeUndefined();
  await db.query('SAVEPOINT invalid_member');
  await expect(db.query("INSERT INTO content_storyline_members(workspace_id,storyline_id,ordinal,source_kind,source_id,role,event) VALUES ($1,$2,1,'discussion','foreign','evidence','{}')",[foreign,id])).rejects.toMatchObject({code:'23503'});
  await db.query('ROLLBACK TO invalid_member');
});

it('只接受可见且已确认的议题，人工指派和解除受保护，合并与撤销沿原始引用解析',async()=>{
  await db.query(migration('022-storyline-topics.sql'));
  const {assignStorylineTopic,readStorylineEvidence}=await import('../../../src/modules/content-library/storylines/topics.js');
  const id=(await db.query('SELECT id FROM content_storylines')).rows[0].id;
  const local=await createEntry(db,ws,{kind:'topic',name:'原议题',state:'confirmed'});
  const target=await createEntry(db,ws,{kind:'topic',name:'目标议题',state:'confirmed'});
  const candidate=await createEntry(db,ws,{kind:'topic',name:'候选'});
  const entity=await createEntry(db,ws,{kind:'entity',name:'人',state:'confirmed'});
  await db.query("SELECT set_config('app.workspace_id',$1,true)",[foreign]);
  const other=await createEntry(db,foreign,{kind:'topic',name:'私有',state:'confirmed'});
  await db.query("SELECT set_config('app.workspace_id',$1,true)",[shared]);
  const common=await createEntry(db,shared,{kind:'topic',name:'共享',state:'confirmed'});
  await db.query("SELECT set_config('app.workspace_id',$1,true)",[ws]);
  for(const bad of [candidate,entity,other]){
    await db.query('SAVEPOINT invalid_topic');
    await expect(assignStorylineTopic(db,ws,id,bad.id,'manual')).rejects.toMatchObject({code:'23514'});
    await db.query('ROLLBACK TO invalid_topic');
  }
  await assignStorylineTopic(db,ws,id,common.id,'rule');
  expect((await readStorylineEvidence(db,ws,id))?.topicId).toBe(common.id);
  await db.query('UPDATE workspaces SET is_shared=false WHERE id=$1',[shared]);
  expect((await readStorylineEvidence(db,ws,id))?.topicId).toBeNull();
  await assignStorylineTopic(db,ws,id,local.id,'manual');
  await assignStorylineTopic(db,ws,id,target.id,'rule');
  const merged=await mergeEntries(db,ws,local.id,target.id);
  expect((await readStorylineEvidence(db,ws,id))?.topicId).toBe(target.id);
  await undoMerge(db,ws,merged.id);
  expect((await readStorylineEvidence(db,ws,id))?.topicId).toBe(local.id);
  await assignStorylineTopic(db,ws,id,null,'manual');
  await assignStorylineTopic(db,ws,id,target.id,'rule');
  expect((await readStorylineEvidence(db,ws,id))?.topicId).toBeNull();
});

it('故事线入口按会话选择工作区，人工挂接和读取返回同一个议题', async () => {
  const { knowledgeRoutes } = await import('../../../src/modules/content-library/routes/knowledge.js');
  await db.query(migration('022-storyline-topics.sql'));
  const id=(await db.query('SELECT id FROM content_storylines')).rows[0].id;
  const topic=await createEntry(db,ws,{kind:'topic',name:'测试议题',state:'confirmed'});
  const app=Fastify();
  await app.register(knowledgeRoutes);
  try {
    selected=null;
    expect((await app.inject('/storylines/'+id+'/members')).statusCode).toBe(403);
    selected=foreign;
    expect((await app.inject('/storylines/'+id+'/members')).statusCode).toBe(404);
    selected=ws;
    const patch=await app.inject({method:'PATCH',url:'/storylines/'+id+'/topic',payload:{topicId:topic.id}});
    expect(patch.statusCode,patch.body).toBe(200);
    const stored=(await app.inject('/storylines/'+id+'/members')).json();
    expect(stored).toEqual(patch.json());
    expect(stored).toMatchObject({id,topicId:topic.id,topicAssignment:'manual'});
    expect(stored.members).toHaveLength(1);
  } finally { await app.close(); selected=null; }
});
