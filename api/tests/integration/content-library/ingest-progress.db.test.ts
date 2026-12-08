import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { PoolClient } from 'pg';
import { expect, it, vi } from 'vitest';
import { getClient } from '../../../src/db/connection.js';

let tx:PoolClient;
let selected:string|null=null;
vi.mock('../../../src/middleware/auth.js',()=>({authenticate:async(req:any)=>{req.auth={workspace:selected && {id:selected}};}}));
vi.mock('../../../src/kernel/workspace/index.js',async(original)=>({...await original<object>(),
  withWorkspaceTx:async(_ws:string,fn:(db:PoolClient)=>Promise<unknown>)=>fn(tx)}));

it('进度、UTC 日报、关键节点和失败清单按当前工作区读取，来源未接入与空库分别表达',async()=>{
  const {ingestRoutes}=await import('../../../src/modules/content-library/routes/ingest.js');
  const app=Fastify();
  const base='/api/v1/knowledge/ingest';
  await app.register(ingestRoutes,{prefix:base});
  tx=await getClient();
  await tx.query('BEGIN');
  try {
    selected=null;
    expect((await app.inject(base+'/progress')).statusCode).toBe(403);
    const createWorkspace=async()=>{
      const id=randomUUID();
      await tx.query("INSERT INTO workspaces(id,name,slug,owner_id) SELECT $1::uuid,'Test',($1::uuid)::text,owner_id FROM workspaces LIMIT 1",[id]);
      return id;
    };
    const ws=await createWorkspace(), other=await createWorkspace();
    const insert=async(w:string,kind:string,extra:{hidden?:boolean;failed?:boolean;pinned?:boolean}={})=>{
      const id=randomUUID();
      await tx.query(`INSERT INTO assets(id,workspace_id,title,content_type,type,source_kind,is_hidden,ai_processing_status,pinned)
        VALUES ($1,$2,$1,'txt',$3,$4,$5,$6,$7)`,[id,w,kind==='meeting'?'transcript':'file',kind==='meeting'?null:kind,!!extra.hidden,extra.failed?'failed':null,!!extra.pinned]);
      return id;
    };
    const doc=await insert(ws,'document',{pinned:true,failed:true});
    await insert(ws,'meeting');await insert(ws,'document',{hidden:true,failed:true,pinned:true});await insert(other,'document',{failed:true,pinned:true});
    await tx.query(`INSERT INTO content_dashboard_config(workspace_id,kind,external_id,data) VALUES ($1,'pin','DOC-7','{"pinned":true}')`,[ws]);
    selected=ws;
    const get=async(path:string)=>{
      const res=await app.inject(base+path);
      expect(res.statusCode,res.body).toBe(200);return res.json();
    };
    expect(await get('/progress')).toEqual({meeting:{ingested:1},document:{ingested:1,archiveRecords:0,cited:0,factsDeferred:0},
      discussion:{ingested:0,sourceConnected:false}});
    expect(await get('/daily?days=2')).toEqual([{day:expect.any(String),meeting:0,document:0,discussion:0},
      {day:expect.any(String),meeting:1,document:1,discussion:0}]);
    expect(await get('/pins')).toEqual([{origin:'115',key:'DOC-7',assetId:null,title:null,status:'unresolved'},
      {origin:'local',key:doc,assetId:doc,title:doc,status:'linked'}]);
    expect(await get('/failures')).toEqual([{assetId:doc,failureId:doc,kind:'document',stage:'asset-analysis',at:expect.any(String)}]);
    expect((await app.inject(base+'/daily?days=0')).statusCode).toBe(400);
    expect((await app.inject(base+'/pins?limit=999')).statusCode).toBe(400);
    selected=other;
    expect(await get('/pins?offset=1')).toEqual([]);
  } finally {await tx.query('ROLLBACK');tx.release();await app.close();}
});
