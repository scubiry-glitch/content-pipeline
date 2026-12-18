import { expect,it } from 'vitest';
import { versionSummary, workerVersions } from '../../../src/kernel/operations/workerVersionReport.js';

const sha='1'.repeat(40), prev='3'.repeat(40), now=Date.now();
const courier={ts:new Date(now-60000).toISOString(),workerSeenAt:new Date(now-90000).toISOString(),courierCommit:sha,workerCommit:sha};
const current=['local-mac','laptop-worker','volcano-beijing','vm46'].map(worker=>({
  worker,build:worker==='local-mac'?sha:sha+'/'+sha,n:21,
}));
it('tracks the executable separately from the process registering it, including the writing courier',()=>{
  expect(versionSummary(sha,now,current,courier).alerts).toEqual([]);
  const v=versionSummary(sha,now,[current[0],{...current[1],build:sha+'/'+prev},current[2],{...current[3],build:'g1.1'}],
    {...courier,workerCommit:'not-a-sha'});
  expect(v.alerts).toContain('worker_version_drift');
  expect(v.alerts).toContain('worker_version_unknown');
  expect(v.nodes.find(n=>n.worker==='laptop-worker')).toMatchObject({host:[sha],peer:[prev]});
  expect(JSON.stringify(v)).not.toContain('not-a-sha');
});
it('ignores a stale inbox heartbeat, reports missing and split builds, tolerates unreachable git',()=>{
  const v=versionSummary(sha,now,[current[0],{...current[0],build:prev}],{...courier,workerSeenAt:new Date(now-20*60000).toISOString()});
  expect(v.alerts).toEqual(expect.arrayContaining(['worker_version_mixed','worker_version_missing']));
  expect(v.nodes.find(n=>n.worker==='moment-inbox')?.peer).toEqual([]);
  expect(versionSummary('unknown',now,current,courier).alerts).toContain('worker_version_baseline_unknown');
  expect(versionSummary(sha,now,current,null).alerts).toContain('worker_version_missing');
});
it('only considers fresh registrations and distinguishes paused nodes from missing code',async()=>{
  const q=async(sql:string)=>{expect(sql).toContain('heartbeat>');expect(sql).not.toContain('NOT paused');return current};
  expect((await workerVersions(q,courier,now,sha)).alerts).toEqual([]);
});
