import {expect,it,vi} from 'vitest';
import {canFallbackClaimQueueItem as gate} from '../../../src/kernel/operations/dispatchPolicy.js';
import {databaseReady} from '../../../src/kernel/operations/readiness.js';
import {processNextRemoteInfographicJob} from '../../../src/modules/content-library/infographics/remoteWorker.js';

const mini={worker:'local-mac',free:1,features:['meeting','ceo','infographic']};
const book={...mini,worker:'laptop-worker'};
for(const task of ['meeting','ceo'] as const) it(task+' 首选空闲时独占，满载和失联立即接管，锁定例外',()=>{
 const opts={task,preferredWorker:task==='meeting'?mini.worker:null,queuedAgeMs:1,routeMode:task==='meeting'?'auto' as const:undefined,workerId:book.worker};
 expect(gate({...opts,liveWorkers:[mini,book]}).allowed).toBe(false);
 expect(gate({...opts,liveWorkers:[{...mini,free:0},book]}).allowed).toBe(true);
 expect(gate({...opts,liveWorkers:[book]}).allowed).toBe(true);
 expect(gate({...opts,preferredWorker:mini.worker,routeMode:'preferred',liveWorkers:[{...mini,free:0},book]}).allowed).toBe(true);
 expect(gate({...opts,liveWorkers:[]}).allowed).toBe(false);
 expect(gate({...opts,liveWorkers:[book],preferredWorker:mini.worker,routeMode:'locked'}).allowed).toBe(false);
});
it('数据库失败和卡住时健康检查失败',async()=>{
 expect(await databaseReady(async()=>({rows:[{ok:1}]}))).toBe(true);
 expect(await databaseReady(async()=>{throw Error()})).toBe(false);
 expect(await databaseReady(()=>new Promise(()=>{}),5)).toBe(false);
});
it('旧进程无有效注册时不能回收或认领信息图',async()=>{
 const query=vi.fn(async(sql:string)=>({rows:sql.includes('to_regclass')?[{jobs:true,workers:true}]:[]}));
 await processNextRemoteInfographicJob({listWorkspaces:async()=>['ws'],workerId:mini.worker,instance:'retired',withWorkspace:async(_,fn)=>fn({query}),renderer:{destination:'test',render:vi.fn()}});
 expect(query.mock.calls.some(([s])=>s.includes('FROM content_infographic_jobs'))).toBe(false);
});

import {workerMetrics} from '../../../src/kernel/operations/workerMetrics.js';
it('统计最近 24 小时的执行结果，保留无样本状态并限定工作区',async()=>{
 const query=vi.fn(async(_s:string,_args:unknown[])=>({rows:[]}));
 expect(await workerMetrics({query},'demo')).toEqual([]);
 const [sql,args]=query.mock.calls[0];
 expect(args).toEqual(['demo']);
 expect(sql.match(/workspace_id\s*=\s*\$1/g)).toHaveLength(2);
 expect(sql).toContain("interval '24 hours'");
});
