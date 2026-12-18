import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  createCourier, createExecutor, relay, type Transport, type Channel, channelFor,
} from '../../../src/kernel/operations/computeExchange.js';

let dir: string, key: Buffer, channel: Channel, send: Transport;
let time = Date.now();
const now = () => time;
const ws = randomUUID();
const claim = { workspaceId: ws, taskId: 'a'.repeat(64), prompt: 'do not log this' };
const compute = vi.fn(async () => ({ result: 'private answer' }));
function pair(wire = send) {
  const mini = createCourier(channel, wire, join(dir,'mini'), now);
  const remote = createExecutor(channel, wire, join(dir,'worker'), ['enrich'], compute, now);
  return { mini, remote };
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'exchange-'));
  key = randomBytes(32);
  channel = channelFor('volcano-beijing', key);
  send = async req => relay(join(dir, 'relay'), req, now());
  compute.mockClear();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('exposes the peer commit only from a live, authenticated heartbeat', async () => {
  const commit = 'a'.repeat(40);
  const mini = createCourier(channel, send, join(dir,'mini'), now);
  const remote = createExecutor(channel, send, join(dir,'worker'), ['enrich'], compute, now, 3, commit);
  expect(mini.peerCommit()).toBe('unknown');
  await remote.tick(); await mini.tick();
  expect(mini.peerCommit()).toBe(commit);
  expect(readFileSync(join(dir,'relay','heartbeat'),'utf8')).not.toContain(commit);
  const alien = createCourier(channelFor('laptop-worker', key), send, join(dir,'other'), now);
  await alien.tick();
  expect(alien.peerCommit()).toBe('unknown');
  time += 45_000;
  expect(mini.peerCommit()).toBe('unknown');
  await remote.tick(); await mini.tick();
  expect(mini.peerCommit()).toBe(commit);
  await remote.shutdown(); await mini.tick();
  expect(mini.peerCommit()).toBe('unknown');
});

it('keeps older executors online without retaining the previous commit', async () => {
  const {mini} = pair();
  for (const commit of ['b'.repeat(40), undefined, 'invalid']) {
    const heart = channel.seal('heart',{kinds:['enrich'],commit},now()+45_000);
    await send({side:'worker',frames:[],heart});
    await mini.tick();
    expect(mini.online('enrich')).toBe(true);
    expect(mini.peerCommit()).toBe(commit?.length === 40 ? commit : 'unknown');
  }
});

it('requires live attestation and confines capabilities and identities', async () => {
  expect(() => channelFor('vm46', key)).toThrow();
  expect(() => channelFor('laptop-worker', Buffer.alloc(8))).toThrow();
  const { mini, remote } = pair();
  await expect(mini.request('enrich', claim)).rejects.toThrow();
  await remote.tick(); await mini.tick();
  expect(mini.online('enrich')).toBe(true);
  expect(mini.online('meeting')).toBe(false);
  await expect(mini.request('meeting', claim)).rejects.toThrow();
  for (const other of [channelFor('volcano-beijing', randomBytes(32)), channelFor('laptop-worker', key)]) {
    const alien = createCourier(other, send, join(dir,'alien'), now);
    await alien.tick().catch(() => {});
    expect(alien.online('enrich')).toBe(false);
  }
  time += 60_000;
  expect(mini.online('enrich')).toBe(false);
});

it('survives dropped request and result acknowledgements without replay or plaintext', async () => {
  let dropJob = true, dropResult = true;
  const packets: string[] = [];
  const { mini, remote } = pair(async msg => {
    const res = await send(msg);
    packets.push(JSON.stringify([msg,res]));
    if (msg.frames.length && msg.side === 'mini' && dropJob) { dropJob = false; throw Error('lost'); }
    if (msg.frames.length && msg.side === 'worker' && dropResult) { dropResult = false; throw Error('lost'); }
    return res;
  });
  await remote.tick(); await mini.tick();
  const saved = mini.request('enrich', claim);
  await mini.tick().catch(() => {});
  await mini.tick();
  await remote.tick(); await remote.drain();
  await remote.tick().catch(() => {});
  const restarted = pair().remote;
  await restarted.tick(); await restarted.drain();
  await mini.tick();
  await expect(saved).resolves.toEqual({ result: 'private answer' });
  await mini.tick(); await restarted.tick();
  expect(compute).toHaveBeenCalledTimes(1);
  expect(compute).toHaveBeenCalledWith('enrich',claim);
  for (const sub of ['mini','relay','worker']) {
    for (const file of readdirSync(join(dir,sub))) packets.push(readFileSync(join(dir,sub,file),'utf8'));
  }
  expect(packets.join('')).not.toMatch(/private answer|do not log this/);
});
it('rejects modified jobs and does not execute expired deliveries', async () => {
  const { mini, remote } = pair(async msg => {
    const res = await send(msg);
    if (msg.side === 'worker') for (const item of res.frames) item.box = 'AAAA' + item.box.slice(4);
    return res;
  });
  await remote.tick(); await mini.tick();
  const saved = mini.request('enrich',claim);
  await mini.tick(); await remote.tick().catch(() => {}); await remote.drain();
  time += 31 * 60_000;
  await pair().remote.tick();
  await mini.tick();
  await expect(saved).rejects.toThrow();
  expect(compute).not.toHaveBeenCalled();
});
it('uses one outstanding poll and sanitizes compute failures', async () => {
  let count = 0;
  const { mini, remote } = pair(async msg => { count++; return send(msg); });
  await remote.tick(); await Promise.all([mini.tick(),mini.tick(),mini.tick()]);
  expect(count).toBe(2);
  compute.mockRejectedValueOnce(Error('private answer'));
  const saved = mini.request('enrich',claim);
  await mini.tick(); await remote.tick(); await remote.drain(); await remote.tick(); await mini.tick();
  await expect(saved).rejects.toThrow('remote compute failed');
});
it('an unrelated courier cannot acknowledge another live process response', async () => {
  const {mini,remote} = pair();
  const other = createCourier(channel,send,join(dir,'other'),now);
  await remote.tick(); await mini.tick();
  const future = mini.request('enrich',claim);
  await mini.tick(); await remote.tick(); await remote.drain(); await remote.tick();
  await other.tick(); await other.tick();
  expect(readdirSync(join(dir,'other'))).toEqual([]);
  await mini.tick();
  await expect(future).resolves.toEqual({result:'private answer'});
});
it('will not begin model work if remaining time can outlive the slot', async () => {
  const {mini,remote} = pair();
  await remote.tick(); await mini.tick();
  const saved = mini.request('enrich',claim);
  await mini.tick(); time += 100_000;
  await remote.tick(); await remote.drain(); await remote.tick(); await mini.tick();
  await expect(saved).rejects.toThrow('remote compute failed');
  expect(compute).not.toHaveBeenCalled();
});
it('rechecks an unsent request after a network break and refuses revoked work', async () => {
  const {mini,remote} = pair();
  await remote.tick(); await mini.tick();
  const verify = vi.fn(async () => {throw Error('revoked');});
  const saved = mini.request('enrich',claim,false,verify);
  await mini.tick(); await remote.tick(); await remote.drain();
  expect(verify).toHaveBeenCalledOnce();
  await expect(saved).rejects.toThrow('exchange authorization expired');
  expect(compute).not.toHaveBeenCalled();
});
it('a draining executor flushes replies without taking on new work', async () => {
  const {mini,remote} = pair();
  await remote.tick(); await mini.tick();
  const first = mini.request('enrich',claim);
  await mini.tick(); await remote.tick(); await remote.drain();
  const second = mini.request('enrich',claim);
  await mini.tick();
  await remote.shutdown(); await mini.tick();
  await expect(first).resolves.toMatchObject({result:'private answer'});
  expect(compute).toHaveBeenCalledTimes(1);
  expect(mini.online('enrich')).toBe(false);
  time += 200_000; await mini.tick();
  await expect(second).rejects.toThrow();
});
