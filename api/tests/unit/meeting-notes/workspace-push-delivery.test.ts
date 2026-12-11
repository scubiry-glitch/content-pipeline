import { beforeEach, expect, it, vi } from 'vitest';
import type { DatabaseAdapter } from '../../../src/modules/meeting-notes/types.js';
const {gate}=vi.hoisted(()=>({gate:vi.fn()}));
vi.mock('../../../src/kernel/egress/index.js',()=>({evaluateEgressGate:gate}));
import { collectAutomaticPushes, deliverPush } from '../../../src/modules/meeting-notes/notifications/delivery.js';
const row={id:'d1',meeting_id:'m1',run_id:'r1',purpose:'automatic',config_revision:1,revision:1,enabled:true,
  webhook_url:'https://open.feishu.cn/open-apis/bot/v2/hook/00000000-0000-4000-8000-000000000001',
  public_base_url:'https://mf.renos.life',confirmed_by:'owner',title:'会议',workspace_name:'工作区',run_state:'succeeded',has_analysis:true};
beforeEach(()=>{gate.mockReset();gate.mockResolvedValue({allowed:true,auditId:'audit'});});
function fixture(data:unknown=row){
  const events:string[]=[];
  const query=vi.fn(async(sql:string,params?:unknown[])=>{
    expect(params?.[0]).toBe('workspace-A');
    return {rows:sql.startsWith('SELECT j.id')&&data?[data]:sql.startsWith('INSERT INTO mn_meeting_shares')?[{id:'published-share'}]:[]};
  });
  const tx=async<T>(ws:string,fn:(db:DatabaseAdapter)=>Promise<T>)=>{expect(ws).toBe('workspace-A');events.push('begin');const r=await fn({query} as DatabaseAdapter);events.push('commit');return r;};
  return {events,query,tx};
}
it('only automatically queues meetings created after activation, excluding historical repair runs',async()=>{
  const f=fixture(null);
  await f.tx('workspace-A',db=>collectAutomaticPushes(db,'workspace-A'));
  const collect=f.query.mock.calls[0];
  expect(collect[0]).toMatch(/s\.workspace_id\s*=\s*\$1/);
  expect(collect[0]).toMatch(/a\.created_at\s*>=\s*s\.activated_at/);
  expect(collect[0]).toMatch(/r\.finished_at\s*>=\s*s\.activated_at/);
  expect(collect[0]).toContain('ON CONFLICT(workspace_id,dedupe_key) DO NOTHING');
});
it('does not send again when the durable delivery is already claimed or sent',async()=>{
  const f=fixture(null),fetcher=vi.fn();
  expect(await deliverPush('workspace-A',f.tx,undefined,fetcher)).toBe(false);
  expect(fetcher).not.toHaveBeenCalled();
});
it('audits and blocks confidential content before making any external call',async()=>{
  gate.mockResolvedValue({allowed:false,auditId:'blocked'});
  const f=fixture({...row,confidentiality:'secret'}),fetcher=vi.fn();
  await deliverPush('workspace-A',f.tx,undefined,fetcher);
  expect(fetcher).not.toHaveBeenCalled();
  expect(f.query.mock.calls.some(([sql])=>sql.includes("state='blocked'"))).toBe(true);
  expect(f.query.mock.calls.some(([sql])=>sql.startsWith('INSERT INTO mn_meeting_shares'))).toBe(false);
  expect(JSON.stringify(gate.mock.calls)).not.toContain('/hook/');
});
it('commits the claim before transport and records only the matching claim result',async()=>{
  const f=fixture(),fetcher=vi.fn(async()=>{expect(f.events.at(-1)).toBe('commit');return new Response('{"code":0}');});
  expect(await deliverPush('workspace-A',f.tx,undefined,fetcher)).toBe(true);
  const finish=f.query.mock.calls.at(-1)!;
  expect(finish[0]).toContain('claim_token=$3');expect(finish[1]?.[3]).toBe('sent');
  const payload=JSON.parse(fetcher.mock.calls[0][1].body);
  expect(JSON.stringify(payload)).toContain('/meeting/shared/');
  expect(JSON.stringify(payload)).not.toContain('/meeting/open/');
});
it('does not send a queued message after its target configuration changes',async()=>{
  const f=fixture({...row,revision:2}),fetcher=vi.fn();
  await deliverPush('workspace-A',f.tx,undefined,fetcher);
  expect(fetcher).not.toHaveBeenCalled();expect(gate).not.toHaveBeenCalled();
});
