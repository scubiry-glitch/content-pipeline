import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { modelJobDatabase } from '../../helpers/modelJobDatabase.js';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { runContentModelJob, type ModelJobInput } from '../../../src/modules/content-library/model/jobs.js';

let pool:pg.Pool, close:()=>Promise<void>, schema:string;
const ws=randomUUID(), other=randomUUID();
const base: ModelJobInput = {workspaceId:ws,job:'summary',revision:'r1',system:'test',prompt:'example',options:{model:'mock'}};
const generated:string[]=[];
const fake={complete:async()=>{throw Error('unexpected transport')},completeWithSystem:async(_:string,p:string)=>{generated.push(p);return 'mock '+p;}};
const connect=()=>pool.connect();
async function enable(id:string, job:string, limit:number) {
  await pool.query("UPDATE workspaces SET settings=jsonb_set(settings,'{contentLibraryModelJobs}',coalesce(settings->'contentLibraryModelJobs','{}') || jsonb_build_object($2::text,jsonb_build_object('enabled',true,'dailyLimit',$3::int))) WHERE id=$1",[id,job,limit]);
}

beforeAll(async()=>{({pool,close,schema}=await modelJobDatabase([ws,other]));});
afterAll(async()=>{await close?.();});

it('默认关闭、上限、缓存、不同任务/租户、每日换日和失败重试均以持久记录为准',async()=>{
  const run=(over:Partial<ModelJobInput>={})=>runContentModelJob({...base,...over},{connect,provider:fake});
  expect((await run()).status).toBe('disabled');
  expect(generated).toEqual([]);
  await enable(ws,'summary',1);
  expect(await run()).toMatchObject({status:'generated',calls:1,output:'mock example'});
  expect(await run()).toMatchObject({status:'cached',calls:0,output:'mock example'});
  expect((await run({revision:'r2'})).status).toBe('limited');
  expect((await run({workspaceId:other})).status).toBe('disabled');
  expect((await run({job:'self_heal'})).status).toBe('disabled');
  expect(generated).toEqual(['example']);
  const usage=await pool.query("SELECT calls,denied FROM content_model_job_daily WHERE workspace_id=$1 AND job='summary'",[ws]);
  expect(usage.rows).toEqual([{calls:1,denied:2}]);
  await pool.query("UPDATE content_model_job_daily SET day=day-1 WHERE workspace_id=$1 AND job='summary'",[ws]);
  expect((await run({revision:'r2'})).status).toBe('generated');
  await enable(other,'summary',2);
  expect((await run({workspaceId:other})).status).toBe('generated');
  await enable(ws,'self_heal',2);
  const input={...base,job:'self_heal' as const};
  const bad={...fake,completeWithSystem:async()=>{throw Error('provider failed')}};
  expect((await runContentModelJob(input,{connect,provider:bad})).status).toBe('failed');
  expect((await runContentModelJob(input,{connect,provider:fake})).status).toBe('generated');
});

it('并发同输入只调用一次，不同输入争同一限额时只允许一个',async()=>{
  await enable(ws,'causality',1);
  let started!:()=>void, finish!:()=>void;
  const running=new Promise<void>(r=>{started=r;}), unblock=new Promise<void>(r=>{finish=r;});
  const slow={...fake,completeWithSystem:async()=>{started();await unblock;return 'done';}};
  const input={...base,job:'causality' as const};
  const first=runContentModelJob(input,{connect,provider:slow});
  try {
    await running;
    const next=await runContentModelJob(input,{connect,provider:slow});
    expect(next).toMatchObject({status:'in_flight',calls:0});
    expect((await runContentModelJob({...input,prompt:'different'},{connect,provider:fake})).status).toBe('limited');
  } finally {finish();}
  expect((await first).status).toBe('generated');
  expect((await runContentModelJob(input,{connect,provider:fake})).status).toBe('cached');
});

it('八个不同输入同时争用单日一个名额，调用与拒绝之和等于请求数', async () => {
  await enable(ws, 'weekly_rebuild', 1);
  const job = 'weekly_rebuild';
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) =>
    runContentModelJob({ ...base, job, prompt: 'parallel-' + i }, { connect, provider: fake })));
  expect(results.filter(result => result.status === 'generated')).toHaveLength(1);
  expect(results.filter(result => result.status === 'limited')).toHaveLength(7);
  expect(generated.filter(prompt => prompt.startsWith('parallel-'))).toHaveLength(1);
  const daily = await pool.query('SELECT calls, denied FROM content_model_job_daily WHERE workspace_id=$1 AND job=$2', [ws, job]);
  expect(daily.rows).toEqual([{ calls: 1, denied: 7 }]);
});

it('任务、模型版本和工作区均隔离缓存，零额度仍可重放本工作区的既有结果', async () => {
  const job = 'topic_candidates';
  await enable(ws, job, 2);
  const run = (model: string) => runContentModelJob({ ...base, job, options: { model } }, { connect, provider: fake });
  expect((await run('model-1')).status).toBe('generated');
  expect((await run('model-2')).status).toBe('generated');
  await enable(ws, job, 0);
  expect((await run('model-1')).status).toBe('cached');
  expect((await run('model-3')).status).toBe('limited');
  await enable(other, job, 0);
  const inOther = await runContentModelJob({ ...base, job, workspaceId: other, options: { model: 'model-1' } }, { connect, provider: fake });
  expect(inOther.status).toBe('limited');
});

it('普通角色在两表只能读写当前工作区，缺少工作区或跨区写入均由数据库阻止', async () => {
  const client = await pool.connect();
  const role = 'job_reader_' + randomUUID().replaceAll('-', '');
  const key = '1'.repeat(64);
  try {
    await client.query('BEGIN');
    await client.query('CREATE ROLE ' + role + ' NOLOGIN NOSUPERUSER NOBYPASSRLS');
    await client.query('GRANT USAGE ON SCHEMA ' + schema + ' TO ' + role);
    await client.query('GRANT SELECT, INSERT, UPDATE ON content_model_job_daily, content_model_job_cache TO ' + role);
    await client.query('SET LOCAL ROLE ' + role);
    for (const id of [ws, other]) {
      await client.query("SELECT set_config('app.workspace_id', $1, true)", [id]);
      await client.query("INSERT INTO content_model_job_daily(workspace_id, job) VALUES ($1, 'rls')", [id]);
      await client.query("INSERT INTO content_model_job_cache(workspace_id, job, input_hash, output) VALUES ($1, 'rls', $2, $3)", [id, key, id]);
    }
    for (const id of [ws, other, '']) {
      await client.query("SELECT set_config('app.workspace_id', $1, true)", [id]);
      const daily = await client.query("SELECT workspace_id FROM content_model_job_daily WHERE job = 'rls'");
      const cache = await client.query("SELECT output FROM content_model_job_cache WHERE job = 'rls'");
      expect(daily.rows).toEqual(id ? [{ workspace_id: id }] : []);
      expect(cache.rows).toEqual(id ? [{ output: id }] : []);
    }
    await client.query("SELECT set_config('app.workspace_id', $1, true)", [ws]);
    for (const [sql, args] of [
      ["INSERT INTO content_model_job_daily(workspace_id, job) VALUES ($1, 'foreign')", [other]],
      ["INSERT INTO content_model_job_cache(workspace_id, job, input_hash, output) VALUES ($1, 'foreign', $2, '')", [other, key]],
    ] as const) {
      await client.query('SAVEPOINT attempt');
      await expect(client.query(sql, [...args])).rejects.toMatchObject({ code: '42501' });
      await client.query('ROLLBACK TO SAVEPOINT attempt');
    }
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});

it('新工作区所有任务均默认关闭，升级前没有用量表时也不会调用模型', async () => {
  const id = randomUUID();
  const never = { ...fake, completeWithSystem: async () => { throw new Error('Unexpected model call'); } };
  await pool.query('INSERT INTO workspaces(id) VALUES ($1)', [id]);
  const jobs: ModelJobInput['job'][] = ['summary', 'semantic_score', 'self_heal', 'causality', 'discussion_analysis', 'infographic', 'weekly_rebuild', 'topic_candidates'];
  for (const job of jobs) {
    expect(await runContentModelJob({ ...base, workspaceId: id, job }, { connect, provider: never }))
      .toEqual({ status: 'disabled', calls: 0 });
  }
  const usage = await pool.query('SELECT job, calls, denied FROM content_model_job_daily WHERE workspace_id=$1 ORDER BY job', [id]);
  expect(usage.rows).toEqual(jobs.sort().map(job => ({ job, calls: 0, denied: 1 })));
  // Only this isolated schema is visible. Renaming simulates an installation before 023.
  await pool.query('ALTER TABLE content_model_job_daily RENAME TO before_023_daily');
  try {
    expect(await runContentModelJob({ ...base, workspaceId: id }, { connect, provider: never }))
      .toEqual({ status: 'disabled', calls: 0 });
  } finally {
    await pool.query('ALTER TABLE before_023_daily RENAME TO content_model_job_daily');
  }
});
