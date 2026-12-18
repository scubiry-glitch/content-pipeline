// The dispatch host keeps the DB credential. An SSH health probe gates every heartbeat.
import 'dotenv/config';
import {execFile} from 'node:child_process';
import {asCommit} from '../config/workerVersion.js';
import {query} from '../db/connection.js';
import {withWorkspaceTx} from '../kernel/workspace/index.js';
import {createDispatch} from '../kernel/operations/dispatch.js';
import {runMomentBatch} from '../modules/content-library/moments/worker.js';
import {publicDrafts} from '../modules/content-library/moments/publicStandby.js';

function exchange(payload:string, versionProbe=false): Promise<unknown> {
  return new Promise((resolve,reject)=>{
    const fail=()=>reject(Error('vm46-unavailable'));
    const child=execFile('/usr/bin/ssh',['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
      '-o','ConnectTimeout=6','root@43.156.49.59','runuser -u nobody -- /usr/bin/node /opt/content-pipeline-g1/public.cjs'
        + (versionProbe ? ' --version-probe' : '')],
      {timeout:15000,maxBuffer:512*1024},(err,out)=>{
        if(err) return fail();
        try {resolve(JSON.parse(out));} catch {fail();}
      });
    child.stdin?.on('error',fail);
    child.stdin?.end(payload);
  });
}
function probeCommit(result:unknown): string {
  // Older bundles ignore the flag and return the empty document batch.
  if(Array.isArray(result) && !result.length) return 'unknown';
  if(result && typeof result==='object' && 'commit' in result) {
    const commit=asCommit(result.commit);
    if(commit!=='unknown' || result.commit==='unknown') return commit;
  }
  throw Error('invalid-probe');
}
let verified=0,checking=false,busy=false,commit='unknown';
const online=()=>Date.now()-verified<35000;
const dispatch=createDispatch({worker:'vm46',machine:'vm46',features:['document'],query,
  tx:withWorkspaceTx, online, peerCommit:()=>online() ? commit : 'unknown'});
async function probe(){
  if(checking)return;
  checking=true;
  try {
    commit=probeCommit(await exchange('[]',true));
    verified=Date.now();
    await dispatch.tick();
  } catch {verified=0;} finally {checking=false;}
}
async function cycle(){
  if(busy||!online())return;
  busy=true;
  try {
    const {rows}=await query('SELECT id::text FROM workspaces ORDER BY id');
    for (const {id} of rows) {
      await dispatch.run(id,'document',async()=>{
        await runMomentBatch(withWorkspaceTx,id,true,false,(db,sources)=>publicDrafts(db,id,sources,exchange));
      }).catch(()=>undefined);
    }
  } finally {busy=false;}
}
setInterval(()=>void probe(),25000);
setInterval(()=>void cycle().catch(()=>undefined),60000);
void probe().then(cycle).catch(()=>undefined);
