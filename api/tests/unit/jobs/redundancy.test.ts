import {describe,it,expect,vi} from 'vitest';
import {canFallbackClaimQueueItem as claim, isRetryableError, choose, isWorkerEligibleForTask, meetingRoute} from '../../../src/kernel/operations/dispatchPolicy.js';
import {stageCheckpoint} from '../../../src/modules/meeting-notes/runs/staged/checkpoint.js';
import {withAccountSlot} from '../../../src/kernel/operations/accountSlots.js';

describe('G1',()=>{
 const local={worker:'local-mac',features:['meeting'],free:1};
 const laptop={...local,worker:'laptop-worker',free:0};
 const job={task:'meeting' as const,workerId:local.worker,preferredWorker:laptop.worker,liveWorkers:[local,laptop],queuedAgeMs:91000};
 it('自动、繁忙转派、锁定与云端隔离',()=>{
   expect(meetingRoute(undefined,undefined)).toBe('auto');
   expect(()=>meetingRoute('locked',undefined)).toThrow();
   expect(()=>meetingRoute('auto','cloud-worker-14')).toThrow();
   expect(claim({...job,routeMode:'auto',queuedAgeMs:0}).allowed).toBe(true);
   expect(claim({...job,routeMode:'preferred'}).allowed).toBe(true);
   expect(claim({...job,routeMode:'locked',liveWorkers:[local]}).allowed).toBe(false);
   expect(claim({...job,workerId:'cloud-worker-14',preferredWorker:null}).allowed).toBe(false);
   expect(claim({...job,workerId:'cloud-worker-14',preferredWorker:'cloud-worker-14'}).allowed).toBe(true);
 });
 it('vm46 只处理公开文档，其他未知节点默认拒绝',()=>{
   expect(choose('document',[{...local,worker:'vm46',features:['document']}])).toBe('vm46');
   for(const f of ['ceo','meeting','excerpt','review','writing','art'] as const) expect(isWorkerEligibleForTask('vm46',f)).toBe(false);
   expect(isWorkerEligibleForTask('unknown','meeting')).toBe(false);
 });
 it('缺前置条件不会耗尽重试',()=>{
   for(const e of ['无 ceo_directors — 先 seed','无 draft brief','无战略线 — 先跑 compass-stars','[CEO] unknown axis: x']) expect(isRetryableError(e)).toBe(false);
   expect(isRetryableError('HTTP 429')).toBe(true);
 });
 it('检查点只复用同版本的已完成结构化结果',async()=>{
   const data=new Map<string,unknown>();
   const db={query:vi.fn(async(_sql:string,p:any[])=>{
     if(p.length===4)data.set(p[2],JSON.parse(p[3]));
     return {rows:[{result:data.get(p[2])}]};
   })};
   const cp=stageCheckpoint(db,'ws','run','hash')!;
   await cp.put('step', {ok:true});
   expect(await cp.get('step')).toEqual({ok:true});
   expect(await stageCheckpoint(db,'ws','run','changed')!.get('step')).toBeUndefined();
   expect(stageCheckpoint(db,null,'run','hash')).toBeUndefined();
 });
 it('跨进程额度在调用异常时也释放',async()=>{
   const release=vi.fn(), query=vi.fn(async()=>({rows:[{ok:true}]}));
   await expect(withAccountSlot({connect:async()=>({query,release})},'bella',2,async()=>{throw Error('fixture')})).rejects.toThrow('fixture');
   expect(query).toHaveBeenCalledTimes(2);
   expect(release).toHaveBeenCalledTimes(1);
 });
});

import { assertMacIdentity } from '../../../src/modules/run-routing/index.js';
it('拒绝 Mini 与 MacBook 身份互换及缺少主机绑定',()=>{
  const config={'local-mac':{host:'mini'},'laptop-worker':{host:'book'}};
  expect(()=>assertMacIdentity('laptop-worker','mini',config)).toThrow();
  expect(()=>assertMacIdentity('local-mac','book',config)).toThrow();
  expect(()=>assertMacIdentity('laptop-worker','book',{})).toThrow();
  expect(()=>assertMacIdentity('laptop-worker','book',config)).not.toThrow();
  expect(()=>assertMacIdentity('local-mac','mini',config)).not.toThrow();
});

import {meetingTarget,beijing,cloudWorker14} from '../../../src/kernel/operations/dispatchPolicy.js';
it('北京合并后仅可显式接会议，旧名称仍然有效',()=>{
 const bj={worker:beijing,features:['meeting'],free:1};
 for(const target of [cloudWorker14,beijing]){
   expect(meetingTarget(target)).toBe(beijing);
   expect(claim({task:'meeting',workerId:beijing,preferredWorker:target,routeMode:'locked',queuedAgeMs:0,liveWorkers:[bj]}).allowed).toBe(true);
 }
 for(const task of ['ceo','excerpt','review'] as const) expect(isWorkerEligibleForTask(beijing,task)).toBe(false);
 for(const target of ['local-mac',null]) expect(claim({task:'meeting',workerId:beijing,preferredWorker:target,queuedAgeMs:200000,liveWorkers:[bj]}).allowed).toBe(false);
 expect(choose('meeting',[bj])).toBeNull();
 expect(meetingTarget(null)).toBe('local-mac');
});
