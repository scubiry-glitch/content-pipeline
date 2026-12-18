import { describe, it, expect } from 'vitest';
import { writingRoute, inboxReady, summarizeWriting } from '../../../src/kernel/operations/writingRoute.js';
import { assessWriting } from '../../../src/modules/content-library/moments/writing.js';
const now = Date.now();
const healthy = { ok:true, at:now, seen:now, mini:true, approved:true };
const nodes = ['volcano-beijing','local-mac'].map(worker=>({worker,free:1,features:[]}));
describe('courier routing',()=>{
  it('requires fresh, matching approval and heartbeat',()=>{
    expect(inboxReady(healthy,now)).toBe(true);
    expect(writingRoute(nodes,healthy,now)).toBe('volcano-beijing');
    expect(writingRoute(nodes,{...healthy,seen:now-200000},now)).toBe('local-mac');
    expect(writingRoute(nodes,{...healthy,ok:false,mini:false},now)).toBeNull();
    expect(writingRoute(nodes,{...healthy,approved:false},now)).toBeNull();
    expect(writingRoute(nodes,{...healthy,at:now-250000},now)).toBeNull();
  });
  it('obeys paused/absent nodes, no busy takeover or virtual third worker',()=>{
    expect(writingRoute(nodes.slice(1),healthy,now)).toBe('local-mac');
    expect(writingRoute(nodes.map(x=>({...x,free:0})),healthy,now)).toBeNull();
    expect(writingRoute([{worker:'vm46',free:1,features:['writing']}],healthy,now)).toBeNull();
  });
  it('isolates workspace, counts only terminal outcomes in adoption',()=>{
    let events=['written','local','retry'].map(outcome=>({type:'job',ws:'a',outcome,ts:new Date(now).toISOString(),reason:outcome==='written'?null:'format'}));
    expect(summarizeWriting([...events,{...events[0],ws:'b'},{...events[0],ts:new Date(0).toISOString()}],'a',now))
      .toMatchObject({written:1,local:1,retry:1,reasons:{format:2}});
  });
});
describe('writing quality',()=>{
  const ok=JSON.stringify({title:'留灯',body:'窗边的灯等着归途的脚步。'});
  it('recovers a single fenced JSON without accepting mixed content',()=>{
    expect(assessWriting('```json\n'+ok+'\n```','摘句：灯下静坐听见雨声')).toMatchObject({reason:null,parsed:{title:'留灯'}});
    expect(assessWriting('说明'+ok,'q').reason).toBe('format');
    expect(assessWriting(ok+ok,'q').parsed).toBeNull();
  });
  it('retains copy and safety checks and attributes rejection',()=>{
    expect(assessWriting(ok,'摘句：窗边的灯等着归途的脚步。').reason).toBe('quote_copy');
    expect(assessWriting(ok,'摘句：其他\n写作角度：留灯——灯下静坐').reason).toBe('angle_copy');
    expect(assessWriting(ok.replace('留灯','123456'),'q').reason).toBe('title');
    expect(assessWriting(null,'q',true).reason).toBe('model_error');
  });
});

import { runMiniBackup, routedClaim } from '../../../src/modules/content-library/moments/courierDispatch.js';
import { momentWritingDigest } from '../../../src/modules/content-library/moments/writingPolicy.js';
import type { MomentTransaction } from '../../../src/modules/content-library/moments/worker.js';
import { vi } from 'vitest';
const env={MOMENTS_WRITING_APPROVAL:momentWritingDigest,MOMENTS_WRITING_CONFIRMED_BY:'test'};
function fixture(locked=false) {
  const events:string[]=[];
  const query=vi.fn(async (sql:string,args?:unknown[])=>{
    expect(args?.[0]).toBe('ws');
    if(sql.includes('FROM dispatch_workers'))return {rows:nodes};
    if(sql.includes('SELECT failed_workers'))return {rows:locked?[]:[{failed_workers:{}}]};
    if(sql.includes('FROM cl_moments'))return {rows:[{id:'card',attempt:1,kind:'letter',confidentiality:'public',quote:'树枝上的小鸟飞过了一片麦田。'}]};
    if(sql.includes('kernel_egress_audit'))events.push('audit');
    if(sql.includes('SET title='))events.push('save');
    return {rows:[{id:'ok'}]};
  });
  const tx:MomentTransaction=async (_,fn)=>{const result=await fn({query} as any);events.push('commit');return result;};
  const writer={model:'glm-5.3-flash',destination:'https://bella-openapi.ke.com/v1/messages',write:async()=>{
    events.push('write');return JSON.stringify({title:'留灯',body:'窗边的灯等着归途的脚步。'});
  }};
  return {tx,writer,events};
}
describe('接管',()=>{
  it('北京健康不抢单，断链后只领取一个新租约，先审计提交，恢复后自动让回',async()=>{
    const {tx,writer,events}=fixture();
    const stat=vi.fn(async()=>{});
    await runMiniBackup(tx,['ws'],healthy,writer,env,stat);
    expect(events).toEqual(['commit']);
    await runMiniBackup(tx,['ws','ws'],{...healthy,ok:false},writer,env,stat);
    expect(events).toEqual(['commit','audit','commit','write','save','commit']);
    expect(stat).toHaveBeenCalledWith(expect.objectContaining({outcome:'written',executor:'local-mac'}));
    expect(JSON.stringify(stat.mock.calls)).not.toContain('留灯');
    await runMiniBackup(tx,['ws'],healthy,writer,env,stat);
    expect(stat).toHaveBeenCalledTimes(1);
    expect(await routedClaim(tx,'ws','volcano-beijing',healthy,writer,env,20)).toMatchObject({id:'card'});
  });
  it('不越过工作区租约或外发审批',async()=>{
    const {tx,writer,events}=fixture(true);
    expect(await routedClaim(tx,'ws','volcano-beijing',healthy,writer,env,20)).toBe('idle');
    await runMiniBackup(tx,['ws'],{...healthy,ok:false},writer,{},async()=>{});
    expect(events).toEqual(['commit']);
  });
});
it('blocks unhealthy intake, skips unapproved materials in adoption and removes unknown reasons',()=>{
  expect(writingRoute(nodes,{...healthy,cooldownUntil:now+60000},now)).toBe('local-mac');
  expect(writingRoute(nodes,{...healthy,claimFailed:true},now)).toBeNull();
  expect(writingRoute(nodes,healthy,now,{'volcano-beijing':new Date(now+60000).toISOString()})).toBe('local-mac');
  const row={ws:'a',type:'job',ts:new Date(now).toISOString(),outcome:'local'};
  expect(summarizeWriting([{...row,reason:'policy'},{...row,reason:'private value'}],'a',now))
    .toMatchObject({policy:1,local:1,reasons:{}});
});

import { settleWritingJob } from '../../../src/modules/content-library/moments/writing.js';
it('expired or superseded leases cannot report local adoption or retry',async()=>{
  const tx:MomentTransaction=async (_,fn)=>fn({query:async()=>({rows:[],rowCount:0})});
  for(const attempt of [1,3]){
    expect(await settleWritingJob(tx,'ws',{id:'card',lease:'l',attempt,quote:'input'},'{}',{fastRetrySeconds:15})).toBe('stale');
  }
});
