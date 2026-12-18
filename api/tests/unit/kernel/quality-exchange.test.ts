import { randomUUID } from 'node:crypto';
import { expect, it,vi } from 'vitest';
import { verifyQualityTicket, type Ticket } from '../../../src/scripts/qualityExchange.js';

const base: Ticket = {
  kind:'review',owner:'lease:123',workspaceId:randomUUID(),runId:randomUUID(),meetingId:randomUUID(),
  batchId:'20261208-laptop',sourceHash:'a'.repeat(64),analysisHash:'b'.repeat(64),inputHash:'c'.repeat(64),pass:'before',
};
const policy = {target:'laptop-worker',workspaceId:base.workspaceId,instance:randomUUID(),online:()=>true};
it('only accepts the historical batch on an online laptop in its original workspace', async () => {
  const query = vi.fn();
  for (const ticket of [{...base,batchId:'unknown'},{...base,workspaceId:randomUUID()},{...base,pass:'unknown'}]) {
    await expect(verifyQualityTicket({query},ticket,policy,null)).rejects.toThrow();
  }
  for (const change of [{target:'volcano-beijing'},{online:()=>false}]) {
    await expect(verifyQualityTicket({query},base,{...policy,...change},null)).rejects.toThrow();
  }
  expect(query).not.toHaveBeenCalled();
});
it('checks asset hashes, worker registration, enabled account and matching live ticket before each call', async () => {
  for (const kind of ['review','staged'] as const) {
    const query = vi.fn().mockResolvedValueOnce({rows:[{}]}).mockResolvedValueOnce({rows:[]});
    const ticket = {...base,kind};
    await verifyQualityTicket({query},ticket,policy,'account');
    const [sql,args] = query.mock.calls[0];
    for(const name of ['source_hash','analysis_hash','lease_until','lease_owner','dispatch_workers','kernel_bella_accounts',
      kind==='review'?'reviews':'staged_repairs','a.workspace_id','a.is_hidden','sha256','input_hash']) expect(sql).toContain(name);
    expect(args).toEqual(expect.arrayContaining([base.workspaceId,base.meetingId,base.owner,base.analysisHash,
      base.inputHash,base.sourceHash,base.batchId,policy.instance,'account',kind==='review'?base.pass:base.runId]));
    await expect(verifyQualityTicket({query},ticket,policy,'account')).rejects.toThrow();
  }
});
it('never attaches a private review poller to the Beijing coordinator', async () => {
  const { loadQualityRunner } = await import('../../../src/scripts/qualityExchange.js');
  await expect(loadQualityRunner('volcano-beijing',true)).resolves.toBeUndefined();
  await expect(loadQualityRunner('laptop-worker',false)).resolves.toBeUndefined();
});
