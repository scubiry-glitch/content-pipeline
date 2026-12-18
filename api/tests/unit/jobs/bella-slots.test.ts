import { describe, expect, it, vi, afterEach } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { accountDigest, sealBella } from '../../../src/kernel/operations/bellaVault.js';
import { assertMeetingWorkspace, withMeetingWorkspace, registerAccountSlots, withModelSlot, withBellaModelSlot } from '../../../src/kernel/operations/accountSlots.js';

const ws=randomUUID();
const master=randomBytes(32);
const baseUrl='http://127.0.0.1:18900';
const accounts=['first','second'].map(name=>({name,uuid:randomUUID(),key:'ak-'+randomUUID()}));
function setup(opts:{busy?:string[], brokenUnlock?:boolean, wrongKey?:boolean, stale?:boolean}={}) {
  const locks=new Set(opts.busy || []);
  const release=vi.fn();
  const query=vi.fn(async(sql:string,p:unknown[])=>{
    if(sql.includes('FROM kernel_bella_accounts')) {
      expect(sql).toMatch(/workspace_id\s*=\s*\$1/);
      expect(sql).toContain('enabled');
      expect(sql).toContain('cooldown_until');
      const available=opts.stale && p.length===2 ? accounts.slice(1) : accounts;
      return {rows:p[0]===ws?available.map(a=>({account_id:accountDigest(a.uuid),sealed:sealBella(master,ws,a)})).filter(r=>!p[1]||r.account_id===p[1]):[]};
    }
    if(sql.includes('pg_try_advisory_lock')) {
      const k=p.join('/');
      const ok=!locks.has(k);
      if(ok)locks.add(k);
      return {rows:[{ok}]};
    }
    if(sql.includes('pg_advisory_unlock')) return {rows:[{ok:locks.delete(p.join('/'))&&!opts.brokenUnlock}]};
    return {rows:[]};
  });
  const pool={connect:vi.fn(async()=>({query,release}))};
  registerAccountSlots(pool,'bella',1,{master:opts.wrongKey?randomBytes(32):master,baseUrl});
  return {pool,query,release,locks};
}
const run=(f:(v?:{token:string})=>Promise<string>, workspace=ws,provider='bella',model='GLM-5.3-Flash')=>
  withMeetingWorkspace(workspace,()=>withBellaModelSlot(provider,model,f, v=>v==='quota'));
describe('workspace Bella slots',()=>{
  afterEach(()=>{vi.restoreAllMocks()});
  it('skips a busy first account on the same session and binds the actual token',async()=>{
    const {pool,query,release}=setup({busy:['pipeline-model:bella:'+accountDigest(accounts[0].uuid)+'/0']});
    expect(await run(async c=>c!.token)).toBe(accounts[1].uuid);
    expect(pool.connect).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(false);
    expect(JSON.stringify(query.mock.calls)).not.toContain(accounts[1].uuid);
  });
  it('saturates two accounts without duplicate leases, releases on exception and uses original account for overflow',async()=>{
    const {locks}=setup();
    const a=await run(async first=>run(async second=>{
      expect(first?.token).not.toBe(second?.token);
      expect(locks.size).toBe(2);
      await expect(run(async c=>{expect(c).toBeUndefined();throw Error('boom')})).rejects.toThrow('boom');
      return 'ok';
    }));
    expect(a).toBe('ok');
    expect(locks.size).toBe(0);
  });
  it('does not mix workspaces, providers, non-staged calls or other models',async()=>{
    const {query}=setup();
    const f=async (c?:{token:string})=>c?.token||'legacy';
    const out=[await run(f,randomUUID()),await run(f,ws,'other'),await run(f,ws,'bella','glm-5.4'),
      await withBellaModelSlot('bella','glm-5.3-flash',f,()=>false),await withModelSlot(f)];
    expect(out).toEqual(Array(5).fill('legacy'));
    expect(query.mock.calls.filter(([s])=>s.includes('FROM kernel_bella_accounts'))).toHaveLength(1);
  });
  it('marks only the selected account on a retryable failure, destroys an unsafe session',async()=>{
    const {query,release}=setup({brokenUnlock:true});
    expect(await run(async()=>'quota')).toBe('quota');
    const update=query.mock.calls.find(([s])=>s.includes('UPDATE kernel_bella_accounts'));
    expect(update?.[1]).toEqual([ws,accountDigest(accounts[0].uuid)]);
    expect(release).toHaveBeenCalledWith(true);
  });
  it('refuses missing or mismatched asset workspaces before using the pool',async()=>{
    setup();
    await withMeetingWorkspace(ws, async()=>{
      expect(()=>assertMeetingWorkspace(ws)).not.toThrow();
      expect(()=>assertMeetingWorkspace(null)).toThrow('workspace');
      expect(()=>assertMeetingWorkspace(randomUUID())).toThrow('workspace');
    });
    await withMeetingWorkspace('',async()=>{
      expect(()=>assertMeetingWorkspace(ws)).toThrow('workspace');
    });
    expect(()=>assertMeetingWorkspace(null)).not.toThrow();
  });
  it('checks cooldown and disablement again after acquiring the account lock',async()=>{
    const {locks}=setup({stale:true});
    expect(await run(async c=>c!.token)).toBe(accounts[1].uuid);
    expect(locks.size).toBe(0);
  });
  it('never calls Pi on a decryption failure and releases a held lock',async()=>{
    const {locks}=setup({wrongKey:true});
    const exec=vi.fn();
    await expect(run(exec)).rejects.toThrow('authentication');
    expect(exec).not.toHaveBeenCalled();
    expect(locks.size).toBe(0);
  });
});
