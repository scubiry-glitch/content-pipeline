/**
 * 小笺写作「收件箱模式」：火山北京不连数据库，只读本地收件箱、调 Bella、把结果放进发件箱。
 * 本机搬运工每轮用一次 ssh 交换：送出新活、确认已入库的结果、取回新结果。
 * 跨境链路丢包只会让交换慢或失败重试，不会让北京端任务卡死或被误判掉线。
 *
 * 文件只含公开摘句与已批准提示词；模型原文只在结果文件里，不进日志。
 */
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { asCommit } from '../../../config/workerVersion.js';
import { momentKindLabels, type MomentKind } from './types.js';

const momentKinds = Object.keys(momentKindLabels) as MomentKind[];

export type InboxJob = {
  v: 1;
  lease: string;
  ws: string;
  id: string;
  kind: MomentKind;
  instructions: string;
  quote: string;
  attempt: number;
  issuedAt: string;
  expiresAt: string;
};

export type InboxResult = {
  v: 1;
  lease: string;
  ws: string;
  id: string;
  ok: boolean;
  raw?: string;
  error?: string;
  startedAt: string;
  finishedAt: string;
};

export type MailboxRequest = { put: InboxJob[]; ack: string[] };
export type MailboxStatus = { seenAt: string; destination: string | null; concurrency: number; workerCommit?: string };
export type MailboxResponse = {
  results: InboxResult[];
  queued: number;
  running: number;
  accepted: number;
  status: MailboxStatus | null;
};

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const isIso = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

export function isInboxJob(v: unknown): v is InboxJob {
  const j = v as Partial<InboxJob> | null;
  return !!j && j.v === 1 && UUID.test(String(j.lease)) && UUID.test(String(j.ws)) && isStr(j.id, 64)
    && (momentKinds as readonly string[]).includes(String(j.kind))
    && isStr(j.instructions, 20000) && isStr(j.quote, 4000)
    && Number.isInteger(j.attempt) && isIso(j.issuedAt) && isIso(j.expiresAt);
}

export function isInboxResult(v: unknown): v is InboxResult {
  const r = v as Partial<InboxResult> | null;
  return !!r && r.v === 1 && UUID.test(String(r.lease)) && UUID.test(String(r.ws)) && isStr(r.id, 64)
    && typeof r.ok === 'boolean' && (r.raw === undefined || (typeof r.raw === 'string' && r.raw.length <= 8192))
    && (r.error === undefined || /^[a-z-]{1,40}$/.test(String(r.error)))
    && isIso(r.startedAt) && isIso(r.finishedAt);
}

const dirsOf = (root: string) => ({
  inbox: join(root, 'inbox'),
  running: join(root, 'running'),
  outbox: join(root, 'outbox'),
  status: join(root, 'status.json'),
});

async function ensureDirs(root: string) {
  const d = dirsOf(root);
  await Promise.all([d.inbox, d.running, d.outbox].map((p) => mkdir(p, { recursive: true, mode: 0o700 })));
  return d;
}

async function writeAtomic(file: string, data: unknown) {
  const tmp = join(file, '..', `.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);
  await writeFile(tmp, JSON.stringify(data), { mode: 0o600 });
  await rename(tmp, file);
}

async function jsonFiles(dir: string): Promise<string[]> {
  return (await readdir(dir).catch(() => [] as string[])).filter((n) => !n.startsWith('.') && n.endsWith('.json'));
}

async function exists(p: string) {
  return stat(p).then(() => true, () => false);
}

/** 北京端：处理一次本机发来的交换请求（经 ssh 的 stdin/stdout 调用）。幂等：重复送达的活不会重复入箱。 */
export async function mailbox(root: string, req: MailboxRequest): Promise<MailboxResponse> {
  const d = await ensureDirs(root);
  for (const lease of Array.isArray(req.ack) ? req.ack : []) {
    if (UUID.test(lease)) await rm(join(d.outbox, `${lease}.json`), { force: true });
  }
  let accepted = 0;
  for (const job of Array.isArray(req.put) ? req.put : []) {
    if (!isInboxJob(job)) continue;
    const name = `${job.lease}.json`;
    if (await exists(join(d.inbox, name)) || await exists(join(d.running, name)) || await exists(join(d.outbox, name))) {
      accepted++;
      continue;
    }
    await writeAtomic(join(d.inbox, name), job);
    accepted++;
  }
  const results: InboxResult[] = [];
  for (const name of await jsonFiles(d.outbox)) {
    const parsed = await readFile(join(d.outbox, name), 'utf8').then((t) => JSON.parse(t) as unknown, () => null);
    if (isInboxResult(parsed)) results.push(parsed);
  }
  const status = await readFile(d.status, 'utf8').then((t) => JSON.parse(t) as MailboxStatus, () => null);
  return {
    results,
    queued: (await jsonFiles(d.inbox)).length,
    running: (await jsonFiles(d.running)).length,
    accepted,
    status,
  };
}

export type InboxWriter = { destination: string; write: (instructions: string, prompt: string) => Promise<string> };

/**
 * 北京端常驻 worker：最多 concurrency 个并行；收件箱 → running（rename 即认领）→ 发件箱。
 * approvedPrompt 用北京本地的已批准提示词核对，防止收件箱被塞进未经批准的指令。
 */
export function createInboxWorker(opts: {
  root: string;
  workerCommit?: string;
  writer: InboxWriter;
  concurrency: number;
  approvedPrompt: (kind: MomentKind) => string | undefined;
  log?: (msg: string) => void;
  now?: () => Date;
}) {
  const { root, writer, approvedPrompt } = opts;
  const concurrency = Math.max(1, Math.min(16, Math.floor(opts.concurrency)));
  const log = opts.log ?? (() => {});
  const now = opts.now ?? (() => new Date());
  const active = new Set<Promise<void>>();

  async function finish(d: ReturnType<typeof dirsOf>, name: string, job: InboxJob, result: Omit<InboxResult, 'v' | 'lease' | 'ws' | 'id'>) {
    await writeAtomic(join(d.outbox, name), { v: 1, lease: job.lease, ws: job.ws, id: job.id, ...result });
    await rm(join(d.running, name), { force: true });
  }

  async function run(d: ReturnType<typeof dirsOf>, name: string) {
    const startedAt = now().toISOString();
    const parsed = await readFile(join(d.running, name), 'utf8').then((t) => JSON.parse(t) as unknown, () => null);
    if (!isInboxJob(parsed)) {
      await rm(join(d.running, name), { force: true });
      log('[moment-inbox] 丢弃格式无效的任务');
      return;
    }
    const job = parsed;
    if (Date.parse(job.expiresAt) <= now().getTime()) {
      await finish(d, name, job, { ok: false, error: 'expired', startedAt, finishedAt: now().toISOString() });
      return;
    }
    if (approvedPrompt(job.kind) !== job.instructions) {
      await finish(d, name, job, { ok: false, error: 'prompt-mismatch', startedAt, finishedAt: now().toISOString() });
      return;
    }
    try {
      const raw = await writer.write(job.instructions, job.quote);
      await finish(d, name, job, { ok: true, raw: raw.slice(0, 8192), startedAt, finishedAt: now().toISOString() });
    } catch {
      await finish(d, name, job, { ok: false, error: 'write-failed', startedAt, finishedAt: now().toISOString() });
    }
  }

  return {
    /** 启动时把上次崩溃遗留在 running 里的活退回收件箱。 */
    async recover() {
      const d = await ensureDirs(root);
      for (const name of await jsonFiles(d.running)) {
        await rename(join(d.running, name), join(d.inbox, name)).catch(() => {});
      }
    },
    /** 补满并发槽，返回本次新开的任务数。 */
    async tick(): Promise<number> {
      const d = await ensureDirs(root);
      // mailbox 可能已换包，版本只能由常驻 worker 随心跳上报。
      await writeAtomic(d.status, {
        seenAt: now().toISOString(), destination: writer.destination, concurrency, workerCommit: opts.workerCommit,
      });
      const free = concurrency - active.size;
      if (free <= 0) return 0;
      const names = (await jsonFiles(d.inbox)).sort();
      let started = 0;
      for (const name of names) {
        if (started >= free) break;
        try {
          await rename(join(d.inbox, name), join(d.running, name));
        } catch {
          continue;
        }
        const p = run(d, name).catch(() => log('[moment-inbox] 任务处理异常')).finally(() => active.delete(p));
        active.add(p);
        started++;
      }
      return started;
    },
    get active() {
      return active.size;
    },
    async drain() {
      await Promise.all([...active]);
    },
  };
}

export type CourierStat = Record<string, string | number | boolean | null>;

export type CourierDeps = {
  stateDir: string;
  courierCommit?: string;
  cap: number;
  leaseMinutes: number;
  graceMinutes?: number;
  workspaces: () => Promise<string[]>;
  claim: (ws: string) => Promise<Omit<InboxJob, 'v' | 'ws' | 'issuedAt' | 'expiresAt'> | 'idle' | 'local' | 'disabled'>;
  settle: (job: InboxJob, raw: string | null, errored: boolean, rejected: (reason:string)=>void) => Promise<string>;
  exchange: (req: MailboxRequest) => Promise<MailboxResponse>;
  stat: (s: CourierStat) => void | Promise<void>;
  now?: () => Date;
};

type Inflight = InboxJob & { delivered: boolean };

/** 本机搬运工：跑一轮。领活 → 一次交换（送活 + 确认 + 取结果）→ 入库。交换失败时活留在本地下轮重送，租约保护不会重复写。 */
export async function runCourierCycle(deps: CourierDeps): Promise<CourierStat> {
  const now = deps.now ?? (() => new Date());
  const courierCommit = asCommit(deps.courierCommit);
  const flightDir = join(deps.stateDir, 'inflight');
  await mkdir(flightDir, { recursive: true, mode: 0o700 });
  const ackFile = join(deps.stateDir, 'acks.json');
  const acks = new Set<string>(await readFile(ackFile, 'utf8').then((t) => JSON.parse(t) as string[], () => []));
  const inflight = new Map<string, Inflight>();
  for (const name of await jsonFiles(flightDir)) {
    const j = await readFile(join(flightDir, name), 'utf8').then((t) => JSON.parse(t) as Inflight, () => null);
    if (j && isInboxJob(j)) inflight.set(j.lease, j);
  }

  const graceMs = (deps.graceMinutes ?? 2) * 60000;
  let lost = 0;
  for (const j of [...inflight.values()]) {
    if (Date.parse(j.expiresAt) + graceMs < now().getTime()) {
      inflight.delete(j.lease);
      await rm(join(flightDir, `${j.lease}.json`), { force: true });
      lost++;
      await deps.stat({ type: 'job', outcome: 'lost', ws: j.ws, attempt: j.attempt });
    }
  }

  let claimed = 0;
  let localOnly = 0;
  let claimError: string | null = null;
  try {
    for (const ws of await deps.workspaces()) {
      while (inflight.size < deps.cap) {
        const c = await deps.claim(ws);
        if (c==='local') await deps.stat({type:'job',ws,outcome:'local',reason:'policy'});
        // 'local'：这张卡不外发（已在库里标记），继续领下一张；每轮最多跳过 50 张防止空转。
        if (c === 'local' && localOnly < 50) {
          localOnly++;
          continue;
        }
        if (typeof c === 'string') break;
        const issued = now();
        const ttl = deps.leaseMinutes * 2 ** (Math.max(1, c.attempt) - 1) * 60000;
        const job: Inflight = {
          ...c, v: 1, ws, issuedAt: issued.toISOString(), expiresAt: new Date(issued.getTime() + ttl).toISOString(), delivered: false,
        };
        await writeAtomic(join(flightDir, `${job.lease}.json`), job);
        inflight.set(job.lease, job);
        claimed++;
      }
      if (inflight.size >= deps.cap) break;
    }
  } catch (err) {
    claimError = (err as { code?: string })?.code ?? 'claim-failed';
  }

  const put = [...inflight.values()].filter((j) => !j.delivered).map(({ delivered: _d, ...j }) => j);
  const t0 = Date.now();
  let resp: MailboxResponse;
  try {
    resp = await deps.exchange({ put, ack: [...acks] });
  } catch (err) {
    const s: CourierStat = {
      type: 'cycle', courierCommit, ok: false, error: 'exchange-failed',
      exchangeMs: Date.now() - t0, claimed, localOnly, lost, inflight: inflight.size, claimError,
    };
    await deps.stat(s);
    return s;
  }
  const exchangeMs = Date.now() - t0;
  for (const j of put) {
    const f = inflight.get(j.lease)!;
    f.delivered = true;
    await writeAtomic(join(flightDir, `${j.lease}.json`), f);
  }
  acks.clear();

  const outcomes: Record<string, number> = {};
  for (const r of resp.results) {
    acks.add(r.lease);
    const j = inflight.get(r.lease);
    if (!j || j.ws !== r.ws || j.id !== r.id) {
      outcomes.late = (outcomes.late ?? 0) + 1;
      await deps.stat({ type: 'job', outcome: 'late', ws:j?.ws ?? null });
      continue;
    }
    let reason:string|null=null;
    let outcome: string;
    try {
      outcome = await deps.settle(j, r.ok ? (r.raw ?? null) : null, !r.ok, r=>{reason=r;});
    } catch (err) {
      acks.delete(r.lease); // 入库失败：不确认，下轮再取
      outcome = 'settle-failed';
      await deps.stat({ type: 'job', outcome, code: (err as { code?: string })?.code ?? null });
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
      continue;
    }
    if (!r.ok && (r.error==='expired'||r.error==='prompt-mismatch')) reason=r.error;
    inflight.delete(r.lease);
    await rm(join(flightDir, `${r.lease}.json`), { force: true });
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    await deps.stat({
      type: 'job', outcome, ws: j.ws, attempt: j.attempt, executor:'volcano-beijing', reason,
      error: r.ok ? null : (r.error==='expired'||r.error==='prompt-mismatch' ? r.error : 'write-failed'),
      roundTripS: Math.round((now().getTime() - Date.parse(j.issuedAt)) / 1000),
      modelS: Math.round((Date.parse(r.finishedAt) - Date.parse(r.startedAt)) / 1000),
    });
  }
  await writeAtomic(ackFile, [...acks]);

  const s: CourierStat = {
    type: 'cycle', courierCommit, ok: true, exchangeMs, claimed, localOnly, sent: put.length, lost, inflight: inflight.size,
    remoteQueued: resp.queued, remoteRunning: resp.running, workerSeenAt: resp.status?.seenAt ?? null,
    results: resp.results.length, outcomes: JSON.stringify(outcomes), claimError,
  };
  const workerCommit = resp.status?.workerCommit;
  if (workerCommit && asCommit(workerCommit) === workerCommit) s.workerCommit = workerCommit;
  await deps.stat(s);
  return s;
}
