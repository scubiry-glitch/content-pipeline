import { expect, it, vi } from 'vitest';
import { planPushShare, publishPushShare } from '../../../src/modules/meeting-notes/notifications/shareLink.js';

it('reuses a valid link for this meeting without extending its expiry or publishing another link', async () => {
  const query=vi.fn().mockResolvedValue({rows:[{id:'existing',share_token:'token',expires_at:'2030-01-01'}]});
  const db={query};
  const plan=await planPushShare(db,'workspace','meeting','owner');
  await publishPushShare(db,plan);
  expect(plan).toMatchObject({id:'existing',token:'token',create:false,expiresAt:'2030-01-01'});
  expect(query).toHaveBeenCalledTimes(1);
  const [sql,params]=query.mock.calls[0];
  expect(params).toEqual(['workspace','meeting']);
  expect(sql).toContain("s.mode='link'");
  expect(sql).toContain('s.expires_at>now()');
});
it('plans in memory and publishes through the source workspace only when explicitly called after the gate', async () => {
  const query=vi.fn().mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rows:[{id:'new'}]});
  const db={query},plan=await planPushShare(db,'workspace','meeting','owner');
  expect(query).toHaveBeenCalledTimes(1);
  expect(plan.create).toBe(true);
  expect(Date.parse(plan.expiresAt!)).toBeGreaterThan(Date.now()+6*86400000);
  await publishPushShare(db,plan);
  expect(query.mock.calls[1][0]).toContain('a.workspace_id=$1 AND a.id=$2');
  expect(query.mock.calls[1][1]).toEqual(['workspace','meeting',plan.id,plan.token,'owner',plan.expiresAt]);
});
it('does not publish when the source asset is deleted or outside the requested workspace', async () => {
  const db={query:vi.fn().mockResolvedValue({rows:[]})};
  const plan=await planPushShare(db,'workspace','meeting','owner');
  await expect(publishPushShare(db,plan)).rejects.toThrow('PUSH_SHARE_SOURCE_UNAVAILABLE');
});
