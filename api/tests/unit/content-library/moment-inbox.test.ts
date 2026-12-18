import { mkdtemp, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createInboxWorker, mailbox, runCourierCycle, type InboxJob, type MailboxRequest,
} from '../../../src/modules/content-library/moments/inbox.js';

const WS = '61307c1b-f493-45d2-803d-1250ad26c14c';
const PROMPT = 'approved-letter-prompt';
let n = 0;
const lease = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

function job(over: Partial<InboxJob> = {}): InboxJob {
  return {
    v: 1, lease: lease(), ws: WS, id: `card-${n}`, kind: 'letter', instructions: PROMPT, quote: '公开摘句',
    attempt: 1, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600000).toISOString(), ...over,
  };
}

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'moment-inbox-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const ls = async (d: string) => (await readdir(join(root, d)).catch(() => [])).filter((x) => !x.startsWith('.'));
const flush = () => new Promise((r) => setTimeout(r, 20));

describe('mailbox (北京端交换)', () => {
  it('收活幂等、拒绝无效活、确认后删结果', async () => {
    const j = job();
    let r = await mailbox(root, { put: [j, j, { ...j, lease: 'bad' } as InboxJob], ack: [] });
    expect(r.accepted).toBe(2);
    expect(await ls('inbox')).toEqual([`${j.lease}.json`]);
    expect(r.queued).toBe(1);

    await mkdir(join(root, 'outbox'), { recursive: true });
    await writeFile(join(root, 'outbox', `${j.lease}.json`), JSON.stringify({
      v: 1, lease: j.lease, ws: WS, id: j.id, ok: true, raw: '{}', startedAt: j.issuedAt, finishedAt: j.issuedAt,
    }));
    r = await mailbox(root, { put: [j], ack: [] });
    expect(r.results).toHaveLength(1);
    r = await mailbox(root, { put: [], ack: [j.lease, '../../etc/passwd'] });
    expect(r.results).toHaveLength(0);
  });
});

describe('createInboxWorker (北京端常驻)', () => {
  it('并发不超过上限，完成后补位', async () => {
    const gates: Array<() => void> = [];
    const worker = createInboxWorker({
      root, concurrency: 5, approvedPrompt: () => PROMPT,
      writer: { destination: 'd', write: () => new Promise((res) => gates.push(() => res('{"title":"t","body":"b"}'))) },
    });
    await mailbox(root, { put: Array.from({ length: 7 }, () => job()), ack: [] });
    expect(await worker.tick()).toBe(5);
    await flush();
    expect(worker.active).toBe(5);
    expect(await ls('inbox')).toHaveLength(2);
    expect(await worker.tick()).toBe(0);
    gates.splice(0, 2).forEach((g) => g());
    await flush();
    expect(await ls('outbox')).toHaveLength(2);
    expect(await worker.tick()).toBe(2);
    gates.splice(0).forEach((g) => g());
    await flush();
    gates.splice(0).forEach((g) => g());
    await worker.drain();
    expect(await ls('outbox')).toHaveLength(7);
    expect(await ls('running')).toHaveLength(0);
  });

  it('提示词不符、已过期、模型失败都回结果但不调用或不泄露原因', async () => {
    let calls = 0;
    const worker = createInboxWorker({
      root, concurrency: 5, approvedPrompt: () => PROMPT,
      writer: { destination: 'd', write: async () => { calls++; throw Error('secret detail'); } },
    });
    const a = job({ instructions: 'injected' });
    const b = job({ expiresAt: new Date(Date.now() - 1000).toISOString() });
    const c = job();
    await mailbox(root, { put: [a, b, c], ack: [] });
    await worker.tick();
    await worker.drain();
    const { results } = await mailbox(root, { put: [], ack: [] });
    const by = Object.fromEntries(results.map((r) => [r.lease, r]));
    expect(by[a.lease].error).toBe('prompt-mismatch');
    expect(by[b.lease].error).toBe('expired');
    expect(by[c.lease].error).toBe('write-failed');
    expect(JSON.stringify(results)).not.toContain('secret');
    expect(calls).toBe(1);
  });

  it('启动时把 running 里的遗留任务退回收件箱', async () => {
    const j = job();
    await mkdir(join(root, 'running'), { recursive: true });
    await writeFile(join(root, 'running', `${j.lease}.json`), JSON.stringify(j));
    const worker = createInboxWorker({ root, concurrency: 1, approvedPrompt: () => PROMPT, writer: { destination: 'd', write: async () => 'x' } });
    await worker.recover();
    expect(await ls('inbox')).toEqual([`${j.lease}.json`]);
  });
});

describe('runCourierCycle (本机搬运工)', () => {
  const courierCommit = 'a'.repeat(40);
  function setup(opts: { claims: number; failExchange?: () => boolean; workerCommit?: string }) {
    const remote = join(root, 'remote');
    const state = join(root, 'state');
    let left = opts.claims;
    const settled: Array<{ id: string; raw: string | null; errored: boolean }> = [];
    const stats: Array<Record<string, unknown>> = [];
    const sentPuts: number[] = [];
    const deps = {
      stateDir: state, cap: 3, leaseMinutes: 60, courierCommit,
      workspaces: async () => [WS],
      claim: async () => {
        if (left <= 0) return 'idle' as const;
        left--;
        const j = job();
        return { lease: j.lease, id: j.id, kind: j.kind, instructions: j.instructions, quote: j.quote, attempt: 1 };
      },
      settle: async (j: InboxJob, raw: string | null, errored: boolean) => { settled.push({ id: j.id, raw, errored }); return raw ? 'written' : 'retry'; },
      exchange: async (req: MailboxRequest) => {
        sentPuts.push(req.put.length);
        if (opts.failExchange?.()) throw Error('ssh-exit-255');
        return mailbox(remote, req);
      },
      stat: (s: Record<string, unknown>) => { stats.push(s); },
    };
    const worker = createInboxWorker({
      root: remote, concurrency: 5, approvedPrompt: () => PROMPT, workerCommit: opts.workerCommit,
      writer: { destination: 'd', write: async () => '{"title":"t","body":"b"}' },
    });
    return { deps, worker, settled, stats, sentPuts, remote, state };
  }

  it.each(['b'.repeat(40), 'unknown'])('只从常驻 worker 心跳接收版本 %s，和本机版本分开记录', async (workerCommit) => {
    const t = setup({ claims: 0, workerCommit });
    const before = await runCourierCycle(t.deps);
    expect(before).not.toHaveProperty('workerCommit');
    await t.worker.tick();
    const { status } = await mailbox(t.remote, { put: [], ack: [] });
    expect(status?.workerCommit).toBe(workerCommit);
    const cycle = await runCourierCycle(t.deps);
    expect(cycle).toMatchObject({ type: 'cycle', ok: true, workerCommit, courierCommit, workerSeenAt: status?.seenAt });
    expect(t.stats.at(-1)).toEqual(cycle);
  });

  it('旧心跳缺少版本时不推测，异常版本不写入统计，结果照常入库', async () => {
    const t = setup({ claims: 1 });
    await runCourierCycle(t.deps);
    await t.worker.tick();
    await t.worker.drain();
    const old = await runCourierCycle(t.deps);
    expect(old).not.toHaveProperty('workerCommit');
    expect(old).toMatchObject({ ok: true, results: 1, courierCommit });
    const { status } = await mailbox(t.remote, { put: [], ack: [] });
    await writeFile(join(t.remote, 'status.json'), JSON.stringify({ ...status, workerCommit: 'secret detail' }));
    const invalid = await runCourierCycle(t.deps);
    expect(invalid.ok).toBe(true);
    expect(invalid).not.toHaveProperty('workerCommit');
    expect(JSON.stringify(t.stats)).not.toContain('secret detail');
    expect(t.settled).toHaveLength(1);
  });

  it('领活受上限约束，送达 → 北京完成 → 下轮入库并确认删除', async () => {
    const t = setup({ claims: 5 });
    const s1 = await runCourierCycle(t.deps);
    expect(s1).toMatchObject({ ok: true, claimed: 3, sent: 3, inflight: 3 });
    await t.worker.tick();
    await t.worker.drain();
    const s2 = await runCourierCycle(t.deps);
    expect(s2).toMatchObject({ ok: true, results: 3 });
    expect(t.settled).toHaveLength(3);
    expect(t.settled.every((x) => x.raw && !x.errored)).toBe(true);
    // 领活在交换之前：本轮腾出的名额下一轮才补
    expect(s2.claimed).toBe(0);
    const s3 = await runCourierCycle(t.deps);
    expect(s3.claimed).toBe(2);
    const outbox = (await readdir(join(t.remote, 'outbox'))).filter((x) => !x.startsWith('.'));
    expect(outbox).toHaveLength(0);
  });

  it('交换失败时活留在本地，下一轮重送且不重复领', async () => {
    let fail = true;
    const t = setup({ claims: 2, failExchange: () => fail });
    const s1 = await runCourierCycle(t.deps);
    expect(s1).toMatchObject({ ok: false, claimed: 2, courierCommit });
    expect(s1).not.toHaveProperty('workerCommit');
    fail = false;
    const s2 = await runCourierCycle(t.deps);
    expect(s2).toMatchObject({ ok: true, claimed: 0, sent: 2 });
    expect(t.sentPuts).toEqual([2, 2]);
    const s3 = await runCourierCycle(t.deps);
    expect(s3).toMatchObject({ sent: 0 });
  });

  it('不外发的卡（local）跳过继续领，不当成没活', async () => {
    const t = setup({ claims: 2 });
    const seq: Array<'local'> = ['local', 'local'];
    const claim = t.deps.claim;
    const s = await runCourierCycle({ ...t.deps, claim: async () => seq.shift() ?? claim() });
    expect(s).toMatchObject({ ok: true, claimed: 2, localOnly: 2 });
  });

  it('超过租约的在途任务记为 lost 并释放名额', async () => {
    const t = setup({ claims: 1 });
    let now = new Date();
    await runCourierCycle({ ...t.deps, now: () => now });
    now = new Date(Date.now() + 63 * 60000);
    const s = await runCourierCycle({ ...t.deps, now: () => now });
    expect(s.lost).toBe(1);
    expect(t.stats.some((x) => x.outcome === 'lost')).toBe(true);
  });
});
