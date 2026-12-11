import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../../../middleware/auth.js';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { buildViewMeta } from '../../../kernel/contracts/index.js';
import { readPushSettings, publicPushSettings, savePushSettings, readPushHistory, PushError } from '../notifications/settings.js';
import { enqueuePushTest, deliverPush, type PushTx } from '../notifications/delivery.js';

export function registerWorkspacePushRoutes(app: FastifyInstance) {
  const root='/workspaces/:workspaceId/push';
  const tx:PushTx=(ws,run)=>withWorkspaceTx(ws,run);
  const handler=(write:boolean,run:(ws:string,actor:string,body:unknown)=>Promise<unknown>)=>async(request:any,reply:any)=>{
    reply.header('cache-control','no-store');
    const ws=z.string().uuid().safeParse(request.params.workspaceId);
    if(!ws.success)return reply.code(400).send({message:'无效工作区'});
    const actor=request.auth.user.id;
    const role=actor==='api-key'?'admin':await tx(ws.data,async db=>(await db.query('SELECT role FROM workspace_members WHERE workspace_id=$1 AND user_id=$2',[ws.data,actor])).rows[0]?.role);
    if(!role || (write&&!['owner','admin'].includes(role)))return reply.code(403).send({message:'需要本工作区 owner/admin 权限'});
    try{return await run(ws.data,actor,request.body);}catch(e){
      if(e instanceof z.ZodError)return reply.code(400).send({message:'请检查推送配置'});
      if(e instanceof PushError)return reply.code(e.status).send({message:e.message});
      return reply.code(500).send({message:'工作区推送操作失败'});
    }
  };
  app.get(root,{preHandler:authenticate},handler(false,async ws=>tx(ws,async db=>({
    ...publicPushSettings(await readPushSettings(db,ws)),deliveries:await readPushHistory(db,ws),meta:buildViewMeta([]),
  }))));
  app.put(root,{preHandler:authenticate},handler(true,async(ws,actor,body)=>tx(ws,async db=>({
    ...await savePushSettings(db,ws,actor,body),meta:buildViewMeta([]),
  }))));
  app.post(root+'/test',{preHandler:authenticate},handler(true,async(ws,_actor,body)=>{
    const input=z.object({requestId:z.string().uuid(),meetingId:z.string().uuid().optional()}).strict().parse(body);
    const id=await tx(ws,db=>enqueuePushTest(db,ws,input.requestId,input.meetingId));
    await deliverPush(ws,tx,id);
    return tx(ws,async db=>({delivery:(await db.query('SELECT id,state,error_code AS "errorCode" FROM mn_workspace_push_deliveries WHERE workspace_id=$1 AND id=$2',[ws,id])).rows[0],meta:buildViewMeta([])}));
  }));
}
