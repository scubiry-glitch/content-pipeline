import { open, readFile } from 'node:fs/promises';
import { writingDir } from '../../config/momentWorker.js';
import { join } from 'node:path';
import { beijing, choose, localMac, type Worker } from './dispatchPolicy.js';

export type WritingHealth = {
  at: number; seen: number; ok: boolean; mini: boolean; approved: boolean; cooldownUntil?:number; claimFailed?:boolean;
};
function fresh(time:number, now:number) {
  return Number.isFinite(time) && time <= now+10000 && now-time < 150000;
}

export function inboxReady(h:WritingHealth, now=Date.now()) {
  return !(Number(h.cooldownUntil)>now) && h.approved===true && h.ok===true && fresh(h.at,now) && fresh(h.seen,now);
}

// The inbox is a transport, never a second owner of volcano-beijing's registration.
export function writingRoute(nodes:Worker[], h:WritingHealth, now=Date.now(), failedWorkers?:unknown) {
  if (h.claimFailed || h.approved!==true || !fresh(h.at,now)) return null;
  const candidates = nodes.filter(n => n.worker===beijing ? inboxReady(h,now)
    : n.worker===localMac && h.mini===true);
  return choose('writing',candidates.map(n=>({...n,features:['writing']})),{nowMs:now,failedWorkers});
}

type Event = {type:string;ws?:string;ts:string;outcome?:string;reason?:string|null;executor?:string};
const reasons = new Set(['title','body','scene','format','commentary','quote_copy','angle_copy','model_error','empty','expired','prompt-mismatch','write-failed','policy']);
export function summarizeWriting(events:Event[],ws:string,now=Date.now()) {
  const counts = {policy:0,written:0,local:0,retry:0,lost:0,late:0,backup:0,reasons:{} as Record<string,number>};
  for (const e of events) {
    if (!e || e.type!=='job' || e.ws!==ws) continue;
    const age=now-Date.parse(e.ts);
    if (!(age>=0 && age<86400000)) continue;
    if (e.reason==='policy') {counts.policy++;continue;}
    const k=e.outcome;
    if (k==='written'||k==='local'||k==='retry'||k==='lost'||k==='late') counts[k]++;
    if (e.executor===localMac && k==='written') counts.backup++;
    if (e.reason && reasons.has(e.reason)) counts.reasons[e.reason]=(counts.reasons[e.reason]??0)+1;
  }
  return counts;
}

export async function readWritingHealth(dir=writingDir()):Promise<WritingHealth|null>{
  try { return JSON.parse(await readFile(join(dir,'writing-health.json'),'utf8')); }
  catch {return null;}
}

export async function writingPanel(ws:string,nodes:Worker[],dir=writingDir(),task?:{failed_workers?:unknown;next_retry_at?:string}){
  const h=await readWritingHealth(dir);
  if (!h) return null;
  const now=Date.now();
  const health={claimFailed:!!h.claimFailed,cooling:Number(h.cooldownUntil)>now,courier:fresh(h.at,now),inbox:inboxReady(h,now),approved:h.approved===true,
    mini:h.mini===true && fresh(h.at,now),route:task?.next_retry_at && Date.parse(task.next_retry_at)>now ? null : writingRoute(nodes,h,now,task?.failed_workers)};
  try {
    const f=await open(join(dir,'stats.jsonl'),'r');
    try {
      const {size}=await f.stat();
      const buf=Buffer.alloc(Math.min(size,4*1024*1024));
      const {bytesRead}=await f.read(buf,0,buf.length,size-buf.length);
      const lines=buf.toString('utf8',0,bytesRead).split('\n');
      if(size>buf.length) lines.shift();
      const events=lines.flatMap(line=>{try{return [JSON.parse(line)]}catch{return []}});
      return {...health,counts:summarizeWriting(events,ws,now),partial:size>buf.length && !(Date.parse(events[0]?.ts)<=now-86400000)};
    } finally {await f.close();}
  } catch {return {...health,counts:null,partial:true};}
}
