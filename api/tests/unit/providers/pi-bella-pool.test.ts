import { describe, it, afterEach, expect, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { accountDigest, sealBella } from '../../../src/kernel/operations/bellaVault.js';
import { withMeetingWorkspace, registerAccountSlots } from '../../../src/kernel/operations/accountSlots.js';
import { PiCliLLMProvider, type PiCliExec } from '../../../src/providers/piCliLlm.js';

const workspace=randomUUID();
const master=randomBytes(32);
const accounts=['one','two'].map(name=>({name,key:'ak-'+randomUUID(),uuid:randomUUID()}));
const ok=JSON.stringify({type:'message_end',message:{role:'assistant',model:'glm-5.3-flash',content:'ok HTTP 429'}});
function setup(exec: PiCliExec, logs: string[] = []) {
  vi.stubEnv('MN_STAGED_PI_MODEL','GLM-5.3-Flash');
  vi.stubEnv('PI_CLI_PROVIDER','bella');
  vi.stubEnv('MN_CLI_429_BACKOFF_MS','0');
  vi.stubEnv('MN_CLI_429_RETRIES','1');
  const cooled:string[]=[];
  const query=async (sql:string,p:unknown[])=>{
    if(sql.includes('FROM kernel_bella_accounts'))return {rows:accounts.map(a=>({
      account_id:accountDigest(a.uuid),sealed:sealBella(master,workspace,a)
    })).filter(r=>(!p[1]||r.account_id===p[1])&&!cooled.includes(r.account_id))};
    if(sql.includes('UPDATE kernel_bella_accounts'))cooled.push(String(p[1]));
    return {rows:[{ok:true}]};
  };
  registerAccountSlots({connect:async()=>({query,release:vi.fn()})},'bella',1,{master,baseUrl:'http://127.0.0.1:18900'});
  const pi=new PiCliLLMProvider({exec,log:l=>logs.push(l)});
  return {cooled, run:()=>withMeetingWorkspace(workspace,()=>pi.generate('synthetic'))};
}
describe('pooled Pi credential isolation',()=>{
  afterEach(()=>vi.unstubAllEnvs());
  it.each(['429 {}','{"code":1302}',''])('cools the failed credential on %s, retries with the next, ignores status in content',async err=>{
    const seen:string[]=[];
    const {run,cooled}=setup(async (_bin,args,_stdin,env)=>{
      const token=env.MN_PI_BELLA_TOKEN!;
      expect(args.join(' ')).not.toContain(token);
      seen.push(token);
      return seen.length===1?{code:err?1:0,stderr:err,stdout:''}:ok;
    });
    expect((await run()).content).toBe('ok HTTP 429');
    expect(seen).toEqual(accounts.map(a=>a.uuid));
    expect(cooled).toEqual([accountDigest(accounts[0].uuid)]);
  });
  it('handles a status reported only in a Pi error event',async()=>{
    const {run,cooled}=setup(async (_bin,_args,_stdin,env)=>env.MN_PI_BELLA_TOKEN===accounts[0].uuid
      ?JSON.stringify({type:'message_end',message:{role:'assistant',stopReason:'error',errorMessage:'HTTP 429',content:[]}}):ok);
    expect((await run()).content).toBe('ok HTTP 429');
    expect(cooled).toEqual([accountDigest(accounts[0].uuid)]);
  });
  it('releases a timed-out account before retrying and hides the thrown detail',async()=>{
    const logs:string[]=[];
    const {run,cooled}=setup(async (_bin,_args,_stdin,env)=>{
      if(env.MN_PI_BELLA_TOKEN===accounts[0].uuid)throw Error('pi CLI timeout 30000ms '+env.MN_PI_BELLA_TOKEN);
      return ok;
    },logs);
    expect((await run()).content).toBe('ok HTTP 429');
    expect(cooled).toEqual([accountDigest(accounts[0].uuid)]);
    expect(logs.join(' ')).not.toContain(accounts[0].uuid);
  });
  it('does not expose a credential echoed by failed CLI stderr or use another account for ordinary errors',async()=>{
    const logs:string[]=[];
    const {run,cooled}=setup(async (_bin,_args,_stdin,env)=>({code:1,stdout:'',stderr:'permission denied '+env.MN_PI_BELLA_TOKEN}),logs);
    await expect(run()).rejects.toThrow(/^pi CLI exit 1$/);
    expect(cooled).toEqual([]);
    expect(logs.join(' ')).not.toContain(accounts[0].uuid);
  });
});

import { ClaudeCliLLMProvider } from '../../../src/providers/claudeCliLlm.js';
describe('explicitly enrolled Claude Code Bella wrapper',()=>{
  afterEach(()=>vi.unstubAllEnvs());
  it('passes only the leased token to the approved wrapper and never to ordinary Claude',async()=>{
    setup(async()=>ok);
    vi.stubEnv('MN_STAGED_CLAUDE_MODEL','glm-5.3-flash');
    vi.stubEnv('CLAUDE_CLI_BIN','/old/claude-cli-wrapper.sh');
    const seen:string[]=[];
    const invoke=new ClaudeCliLLMProvider({exec:async(bin,args,_prompt,env)=>{
      expect(args.join(' ')).not.toContain(accounts[0].uuid);
      seen.push(bin+':'+(env.MN_BELLA_SLOT_TOKEN||'legacy'));
      return JSON.stringify({type:'result',result:'OK',modelUsage:{'glm-5.3-flash':{}}});
    }});
    vi.stubEnv('MN_BELLA_CLAUDE_WRAPPER','/new/claude-cli-wrapper.sh');
    await withMeetingWorkspace(workspace,()=>invoke.generate('OK'));
    await invoke.generate('OK');
    vi.stubEnv('MN_BELLA_CLAUDE_WRAPPER','');
    await withMeetingWorkspace(workspace,()=>invoke.generate('OK'));
    expect(seen).toEqual(['/new/claude-cli-wrapper.sh:'+accounts[0].uuid,'/old/claude-cli-wrapper.sh:legacy','/old/claude-cli-wrapper.sh:legacy']);
  });
  it('hides pooled Claude stderr and cools the account on a real gateway status',async()=>{
    const {cooled}=setup(async()=>ok);
    vi.stubEnv('MN_STAGED_CLAUDE_MODEL','glm-5.3-flash');
    vi.stubEnv('MN_BELLA_CLAUDE_WRAPPER','/new/claude-cli-wrapper.sh');
    vi.stubEnv('MN_CLI_429_RETRIES','0');
    const invoke=new ClaudeCliLLMProvider({exec:async()=>({code:1,stdout:'',stderr:'HTTP 429 '+accounts[0].uuid})});
    await expect(withMeetingWorkspace(workspace,()=>invoke.generate('OK'))).rejects.toThrow(/^claude CLI exit 1 \(HTTP 429\)$/);
    expect(cooled).toEqual([accountDigest(accounts[0].uuid)]);
  });
});
