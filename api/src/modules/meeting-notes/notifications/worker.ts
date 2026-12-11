import type { DatabaseAdapter } from '../types.js';
import { collectAutomaticPushes, deliverPush, type PushTx } from './delivery.js';

export async function runWorkspacePushCycle(db: DatabaseAdapter, tx: PushTx) {
  const workspaces=(await db.query(`SELECT workspace_id FROM mn_workspace_push_settings WHERE enabled
    UNION SELECT workspace_id FROM mn_workspace_push_deliveries WHERE state IN ('pending','sending')`)).rows;
  for(const {workspace_id:ws} of workspaces){
    await tx(ws,client=>collectAutomaticPushes(client,ws));
    for(let i=0;i<10;i++)if(!await deliverPush(ws,tx))break;
  }
}
export function startWorkspacePushWorker(db: DatabaseAdapter, tx: PushTx, onError: (code: string)=>void) {
  let running=false;
  const tick=async()=>{if(running)return;running=true;try{await runWorkspacePushCycle(db,tx);}catch{onError('WORKSPACE_PUSH_CYCLE_FAILED');}finally{running=false;}};
  const timer=setInterval(()=>void tick(),10_000);timer.unref();void tick();
  return ()=>clearInterval(timer);
}
