import Fastify from 'fastify';
import { beforeEach, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({role:'member',save:vi.fn(),history:vi.fn().mockResolvedValue([])}));
vi.mock('../../../src/middleware/auth.js',()=>({authenticate:async(req:any)=>{req.auth={user:{id:'user'}};}}));
vi.mock('../../../src/kernel/workspace/index.js',()=>({withWorkspaceTx:async(_ws:string,fn:any)=>fn({query:async()=>({rows:mocks.role?[{role:mocks.role}]:[]})})}));
vi.mock('../../../src/modules/meeting-notes/notifications/settings.js',async original=>({
  ...await original<typeof import('../../../src/modules/meeting-notes/notifications/settings.js')>(),
  savePushSettings:mocks.save,readPushHistory:mocks.history,readPushSettings:vi.fn().mockResolvedValue(undefined),
}));
import { registerWorkspacePushRoutes } from '../../../src/modules/meeting-notes/routes/workspacePush.js';
const url='/workspaces/00000000-0000-4000-8000-000000000001/push';
beforeEach(()=>{mocks.role='member';mocks.save.mockClear();});
it('requires owner/admin for configuration and actual test sends',async()=>{
  const app=Fastify();registerWorkspacePushRoutes(app);
  for(const [method,path] of [['PUT',url],['POST',url+'/test']] as const){
    expect((await app.inject({method,url:path,payload:{}})).statusCode).toBe(403);
  }
  expect(mocks.save).not.toHaveBeenCalled();await app.close();
});
it('rejects nonmembers and gives members only the masked settings view',async()=>{
  const app=Fastify();registerWorkspacePushRoutes(app);
  const member=await app.inject(url);expect(member.statusCode).toBe(200);expect(member.json()).toHaveProperty('meta');
  expect(member.json()).not.toHaveProperty('webhookUrl');
  mocks.role='';expect((await app.inject(url)).statusCode).toBe(403);await app.close();
});
