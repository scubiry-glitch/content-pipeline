import { describe, expect, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { accountDigest, openBella, putVerifiedBella, sealBella } from '../../../src/kernel/operations/bellaVault.js';

const pair = {name:'fixture', uuid:randomUUID(), key:'ak-'+randomUUID()};
const master = randomBytes(32);
const workspace = randomUUID();

describe('Bella meeting credential vault', () => {
  it('round-trips with independent nonces, binds account and workspace, rejects tampering', () => {
    const id = accountDigest(pair.uuid);
    const boxed = sealBella(master,workspace,pair);
    expect(boxed).not.toEqual(sealBella(master,workspace,pair));
    expect(openBella(master,workspace,id,boxed)).toEqual(pair);
    expect(() => openBella(master,randomUUID(),id,boxed)).toThrow();
    expect(() => openBella(master,workspace,'other',boxed)).toThrow();
    expect(() => openBella(randomBytes(32),workspace,id,boxed)).toThrow();
    boxed[18] ^= 1;
    expect(() => openBella(master,workspace,id,boxed)).toThrow();
  });
  it('rejects bad credentials and unverified responses before SQL', async () => {
    const db = {query:vi.fn()};
    for (const receipt of [{status:401,verified:true,model:'glm-5.3-flash'}, {status:200,verified:false,model:'glm-5.3-flash'}, {status:200,verified:true,model:'other'}]) {
      await expect(putVerifiedBella(db,master,workspace,pair,receipt)).rejects.toThrow();
    }
    expect(()=>sealBella(master,workspace,{...pair,uuid:'bad'})).toThrow();
    expect(db.query).not.toHaveBeenCalled();
  });
  it('uses a workspace-scoped upsert without exposing plaintext or enabling real traffic', async () => {
    const db = {query:vi.fn().mockResolvedValue({rows:[]})};
    await putVerifiedBella(db,master,workspace,pair,{status:200,verified:true,model:'glm-5.3-flash'});
    const [sql,params]=db.query.mock.calls[0];
    expect(sql).toMatch(/ON CONFLICT\s*\(workspace_id,\s*account_id\)/i);
    expect(sql).not.toMatch(/enabled\s*=\s*true/i);
    expect(params[0]).toBe(workspace);
    expect(params[1]).toBe(accountDigest(pair.uuid));
    expect(openBella(master,workspace,params[1],params[2])).toEqual(pair);
    for(const v of Object.values(pair)) expect(JSON.stringify([sql,params])).not.toContain(v);
  });
  it('migration isolates workspaces with RLS, starts disabled and has no plaintext key columns', () => {
    const sql=readFileSync('src/db/migrations/057-bella-accounts.sql','utf8');
    expect(sql).toMatch(/workspace_id uuid NOT NULL/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toContain("current_setting('app.workspace_id'");
    expect(sql).toMatch(/enabled boolean NOT NULL DEFAULT false/);
    expect(sql).toMatch(/sealed bytea NOT NULL/);
  });
});
