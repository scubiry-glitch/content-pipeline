import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { workspaceTestDatabase } from '../../helpers/workspaceTestDatabase.js';
import { generateMomentArt, momentArtDigest } from '../../../src/modules/content-library/moments/art.js';
import type { MomentTransaction } from '../../../src/modules/content-library/moments/worker.js';

const ws = randomUUID();
const env = { MOMENTS_ART_APPROVAL: momentArtDigest, MOMENTS_ART_CONFIRMED_BY: 'demo', BELLA_API_KEY: 'mock' };
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGMQMgmrmLUHAAYnAmsO3tV6AAAAAElFTkSuQmCC';
let fixture: Awaited<ReturnType<typeof workspaceTestDatabase>>;
const tx: MomentTransaction = async (workspaceId, fn) => {
  const client = await fixture.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.workspace_id',$1,true)",[workspaceId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
};
beforeAll(async () => {
  fixture = await workspaceTestDatabase([ws]);
  await fixture.pool.query('CREATE TABLE assets(workspace_id uuid, id varchar(50), UNIQUE (workspace_id,id))');
  const audit = readFileSync('src/db/migrations/049-confidentiality-and-egress-audit.sql','utf8');
  await fixture.pool.query(audit.slice(audit.indexOf('CREATE TABLE IF NOT EXISTS kernel_egress_audit')));
  const sql = readFileSync('src/modules/content-library/migrations/037-moments.sql','utf8');
  await fixture.pool.query(sql);
  await fixture.pool.query(sql);
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => { await fixture?.close(); });

it('并发领取只发一次，发送时另一个连接已经能读到审计',async () => {
  const send = vi.fn(async () => {
    const audit = await tx(ws, db => db.query(
      'SELECT human_confirmed, confirmed_by FROM kernel_egress_audit WHERE workspace_id=$1 AND $2=ANY(item_ids)',
      [ws,'source-moments/letter']));
    expect(audit.rows).toEqual([{human_confirmed:true,confirmed_by:'demo'}]);
    return Response.json({data:[{b64_json:png}]});
  });
  vi.stubGlobal('fetch',send);
  const run = () => generateMomentArt(tx,ws,'letter',env);
  expect((await Promise.all([run(),run(),run()])).sort()).toEqual(['ready','skip','skip']);
  expect(await run()).toBe('skip');
  expect(send).toHaveBeenCalledTimes(1);
  const result = await tx(ws, db=>db.query("SELECT attempts,image_data FROM cl_moment_art WHERE workspace_id=$1 AND kind='letter'",[ws]));
  expect(result.rows).toEqual([{attempts:1,image_data:Buffer.from(png,'base64')}]);
});

it('网络失败持久退避，重启不重复领取，达到四次上限后停止',async () => {
  const send = vi.fn(async () => new Response('unavailable',{status:503}));
  vi.stubGlobal('fetch',send);
  const run=()=>generateMomentArt(tx,ws,'echo',env);
  for (let n=1;n<=4;n++) {
    await expect(run()).rejects.toThrow('503');
    expect(await run()).toBe('skip');
    const row = await tx(ws,db=>db.query(
      "SELECT attempts, image_data, round(extract(epoch from (next_attempt_at-now()))/60)::int AS delay FROM cl_moment_art WHERE workspace_id=$1 AND kind='echo'",[ws]));
    expect(row.rows).toEqual([{attempts:n,image_data:null,delay:15*2**(n-1)}]);
    await tx(ws,db=>db.query("UPDATE cl_moment_art SET next_attempt_at=now() WHERE workspace_id=$1 AND kind='echo'",[ws]));
  }
  expect(await run()).toBe('skip');
  expect(send).toHaveBeenCalledTimes(4);
});
