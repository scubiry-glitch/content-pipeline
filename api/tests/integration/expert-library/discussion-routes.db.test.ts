import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { PoolClient } from 'pg';
import { expect, it, vi } from 'vitest';
import { getClient } from '../../../src/db/connection.js';
import { ExpertEngine } from '../../../src/modules/expert-library/ExpertEngine.js';

let tx:PoolClient;
let selected:string|null=null;
let credential:'session'|'api-key'|'anonymous'='session';
vi.mock('../../../src/middleware/auth.js',async(original)=>({...await original<object>(),
  authenticate:async(req:any,reply:any)=>{if (credential==='anonymous') return reply.code(401).send({error:'Unauthorized'});req.auth={via:credential,workspace:selected && {id:selected}};}}));
vi.mock('../../../src/kernel/workspace/index.js',async(original)=>({...await original<object>(),
  withWorkspaceTx:async(_ws:string,fn:(db:PoolClient)=>unknown)=>fn(tx)}));

it('相同讨论在各工作区只匹配本区及共享专家，统计使用同一目录，任务匹配保留原格式',async()=>{
  const {createRouter}=await import('../../../src/modules/expert-library/router.js');
  const app=Fastify();
  const engine=new ExpertEngine({db:{query:async()=>({rows:[]})},llm:{} as any});
  await app.register(createRouter(engine));
  tx=await getClient();
  await tx.query('BEGIN');
  try {
    const a=randomUUID(),b=randomUUID(),shared=randomUUID();
    await tx.query('CREATE TEMP TABLE expert_profiles(expert_id text,name text,domain text[],display_metadata jsonb,is_active boolean,workspace_id uuid,persona jsonb,method jsonb,emm jsonb,signature_phrases text[])');
    await tx.query('CREATE TEMP TABLE _shared_workspace_ids(id uuid)');
    await tx.query('INSERT INTO _shared_workspace_ids VALUES ($1)',[shared]);
    for(const [id,w,active] of [['E02-A',a,true],['E02-B',b,true],['E02-S',shared,true],['E02-H',a,false]]) {
      await tx.query("INSERT INTO expert_profiles VALUES ($1,$1,ARRAY['信贷'],'{}',$3,$2)",[id,w,active]);
    }
    const match=(payload:object)=>app.inject({method:'POST',url:'/match',payload});
    selected=a;
    const stats=await app.inject('/stats');
    expect(stats.statusCode,stats.body).toBe(200);
    expect(stats.json()).toMatchObject({status:'success',data:{total:2}});
    const first=await match({text:'银行信贷'});
    expect(first.statusCode,first.body).toBe(200);
    expect(first.json().data.map((r:any)=>r.id)).toEqual(['E02-A','E02-S']);
    expect(Object.keys(first.json().data[0]).sort()).toEqual(['id','name','level','domain','title','score','reason','core'].sort());
    selected=b;
    expect((await match({text:'银行信贷',topK:1})).json().data.map((r:any)=>r.id)).toEqual(['E02-B']);
    expect((await match({text:'信贷',topK:-1})).statusCode).toBe(400);
    expect((await match({text:'  '})).statusCode).toBe(400);
    const task=await match({topic:'信贷'});
    expect(task.json().domainExperts.map((r:any)=>r.expert.expert_id)).toEqual(['E02-B','E02-S']);
    selected=null;
    expect((await app.inject('/stats')).statusCode).toBe(403);
    expect((await match({text:'信贷'})).statusCode).toBe(403);
    expect((await match({topic:'银行'})).statusCode).toBe(403);
    credential='anonymous';
    expect((await match({topic:'银行'})).statusCode).toBe(401);
    credential='api-key';
    expect((await match({topic:'银行'})).json()).toMatchObject({domainExperts:[],matchReasons:expect.any(Array)});
  } finally {await tx.query('ROLLBACK');tx.release();await app.close();}
});
