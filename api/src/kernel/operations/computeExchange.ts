// Private, store-and-forward messages. Only the two endpoints have the channel key.
// A delivery retry has the same id and ciphertext. A model call is never retried here.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, closeSync, readFileSync,
  readdirSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { asCommit } from '../../config/workerVersion.js';

export type Target = 'volcano-beijing' | 'laptop-worker';
export type Kind = 'meeting' | 'enrich' | 'art' | 'infographic';
export const supported: Kind[] = ['meeting','enrich','art','infographic'];
export const packetLimit = 24 * 1024 * 1024;
type Frame = { id: string; expires: number; box: string };
type Batch = { side: 'mini' | 'worker'; frames: Frame[]; ack?: string[]; want?: string[]; heart?: Frame };
type Reply = { frames: Frame[]; heart?: Frame };
export type Transport = (msg: Batch) => Promise<Reply>;
const validId = (id: string) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
const idFor = () => randomUUID().replaceAll('-','');
const horizon = 30 * 60_000;
const isValid = (f: Frame, now: number) =>
  f && validId(f.id) && Number.isSafeInteger(f.expires) && f.expires > now && f.expires <= now + horizon &&
  typeof f.box === 'string' && f.box.length < packetLimit - 4096;
const pathFor = (root: string, prefix: string, id: string) => {
  if (!validId(id)) throw Error('bad frame id');
  return join(root, prefix + '-' + id);
};
function prepare(root: string) {
  mkdirSync(root, { mode: 0o700, recursive: true });
  if (statSync(root).mode & 0o077) chmodSync(root, 0o700);
}

function store(file: string, frame: Frame, replace = false) {
  if (!replace && existsSync(file)) return;
  const temp = file + '.' + idFor();
  const fd = openSync(temp,'wx',0o600);
  try { writeFileSync(fd, JSON.stringify(frame)); fsyncSync(fd); }
  finally { closeSync(fd); }
  if (replace) renameSync(temp, file);
  else {
    try { linkSync(temp, file); }
    catch (e: any) { if (e.code !== 'EEXIST') throw e; }
    finally { unlinkSync(temp); }
  }
}
function read(file: string, now: number): Frame | undefined {
  try {
    const frame = JSON.parse(readFileSync(file, 'utf8'));
    if (isValid(frame, now)) return frame;
  } catch (e: any) { if (e.code !== 'ENOENT') throw Error('bad exchange storage'); }
}
// Only temporary protocol files in this private spool, never source or DB records.
function sweep(root: string, now: number) {
  const names = readdirSync(root);
  for (const name of names) {
    if (!/^(?:job|out|lock|done|saved)-[a-f0-9]{32}(?:\.[a-f0-9]{32})?$/.test(name)) continue;
    const path = join(root, name);
    try { if (statSync(path).mtimeMs < now - 2 * horizon) unlinkSync(path); }
    catch (e: any) { if (e.code !== 'ENOENT') throw e; }
  }
  return names;
}
function capped(items: Iterable<Frame>) {
  const batch: Frame[] = [];
  let size = 4096;
  for (const f of items) {
    if (size + f.box.length + 160 > packetLimit) break;
    batch.push(f);
    size += f.box.length + 160;
    if (batch.length === 16) break;
  }
  return batch;
}

// Relay host sees only random ids, deadlines, packet sizes and encrypted bytes.
export function relay(root: string, msg: Batch, now = Date.now()): Reply {
  prepare(root);
  const mini = msg.side === 'mini';
  if ((!mini && msg.side !== 'worker') || !Array.isArray(msg.frames) || msg.frames.length > 16) throw Error('bad batch');
  if (!mini && msg.heart && isValid(msg.heart, now)) store(join(root,'heartbeat'), msg.heart, true);
  const path = (prefix: string, id: string) => pathFor(root,prefix,id);
  for (const id of (mini ? msg.ack ?? [] : [])) {
    // Retain a tombstone for late retransmissions.
    const item = read(path('out',id),now);
    if (item) store(path('done',id), { ...item, box:'' });
  }
  for (const frame of msg.frames) {
    if (!isValid(frame, now) || existsSync(path('done',frame.id))) continue;
    if (!mini && !existsSync(path('job',frame.id))) continue;
    store(path(mini ? 'job':'out',frame.id), frame);
  }
  const names = sweep(root, now);
  function* deliver() {
    for (const name of names) {
      if (!name.startsWith(mini ? 'out-' : 'job-')) continue;
      const id = name.slice(4);
      if (mini && !msg.want?.includes(id)) continue;
      if (!validId(id) || existsSync(path('done',id)) || (!mini && existsSync(path('out',id)))) continue;
      const frame = read(join(root,name),now);
      if (frame && id === frame.id) yield frame;
    }
  }
  return { frames: capped(deliver()), heart: mini ? read(join(root,'heartbeat'),now) : undefined };
}

type Direction = 'job' | 'out' | 'heart';
export function channelFor(target: string, key: Buffer) {
  if ((target !== 'volcano-beijing' && target !== 'laptop-worker') || key.length !== 32) throw Error('bad channel');
  const aad = (d: Direction,id: string,expires: number) => Buffer.from(['v1',target,d,id,expires].join('/'));
  return {
    target,
    seal(d: Direction, value: unknown, expires: number, id = idFor()): Frame {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm',key,iv);
      cipher.setAAD(aad(d,id,expires));
      const data = cipher.update(JSON.stringify(value),'utf8');
      const box = Buffer.concat([iv,data,cipher.final(),cipher.getAuthTag()]).toString('base64');
      if (box.length > packetLimit - 8192) throw Error('frame too large');
      return { id, expires, box };
    },
    open(d: Direction, f: Frame, now: number) {
      if (!isValid(f,now)) return null;
      try {
        const buf = Buffer.from(f.box,'base64');
        const decipher = createDecipheriv('aes-256-gcm',key,buf.subarray(0,12));
        decipher.setAAD(aad(d,f.id,f.expires));
        decipher.setAuthTag(buf.subarray(-16));
        return JSON.parse(Buffer.concat([decipher.update(buf.subarray(12,-16)),decipher.final()]).toString());
      } catch { return null; }
    },
  };
}
export type Channel = ReturnType<typeof channelFor>;

function single(run: () => Promise<void>) {
  let pending: Promise<void> | undefined;
  return () => pending ??= run().finally(() => { pending = undefined; });
}

export function createCourier(channel: Channel, send: Transport, root: string, now = Date.now) {
  prepare(root);
  const ack = new Set<string>();
  const pending = new Map<string, {
    frame: Frame; sent: boolean; verify?: () => Promise<void>; resolve: (v: unknown) => void; reject: (e: Error) => void;
  }>();
  let expires = 0, live: Kind[] = [], commit = 'unknown';
  const online = (kind: Kind) => expires > now() && live.includes(kind);
  const expire = () => {
    for (const [id, task] of pending) {
      if (task.frame.expires > now()) continue;
      pending.delete(id);
      task.reject(Error('exchange deadline exceeded'));
    }
  };
  const tick = single(async () => {
    expire();
    const receipt = [...ack];
    const frames: Frame[] = [];
    const candidates = capped([...pending.values()].filter(t => !t.sent).map(t => t.frame));
    for (const f of candidates) {
      const task = pending.get(f.id)!;
      try {
        if (task.verify) await task.verify();
        if (expires <= now() || f.expires <= now()) throw Error();
        frames.push(f);
      } catch {
        pending.delete(f.id);
        task.reject(Error('exchange authorization expired'));
      }
    }
    const res = await send({ side:'mini', frames, ack: receipt, want: [...pending.keys()] });
    for (const id of receipt) ack.delete(id);
    for (const f of frames) {
      const task = pending.get(f.id);
      if (task) task.sent = true;
    }
    if (res.heart) {
      const state = channel.open('heart', res.heart, now());
      if (Array.isArray(state?.kinds) && res.heart.expires <= now()+60_000) {
        expires = res.heart.expires;
        live = state.kinds;
        commit = asCommit(state.commit);
      }
    }
    for (const frame of res.frames) {
      const reply = channel.open('out',frame,now());
      if (!reply || typeof reply.ok !== 'boolean') continue;
      const task = pending.get(frame.id);
      if (!task || frame.expires !== task.frame.expires) continue;
      store(pathFor(root,'saved',frame.id),frame);
      ack.add(frame.id);
      pending.delete(frame.id);
      if (reply.ok) task?.resolve(reply.value);
      else task?.reject(Error('remote compute failed'));
    }
    sweep(root, now());
  });
  return {
    tick, online, pending: () => pending.size, busy: () => pending.size > 0 || ack.size > 0,
    peerCommit: () => supported.some(online) ? commit : 'unknown',
    async request(kind: Kind, payload: unknown, probe = false, verify?: () => Promise<void>) {
      if (!online(kind) || pending.size >= 16) throw Error('remote unavailable');
      const timeout = kind === 'meeting' ? 720_000 : kind === 'enrich' ? 180_000 : 240_000;
      const frame = channel.seal('job',{kind,payload,probe},now()+(probe ? 90_000 : timeout));
      return new Promise<unknown>((resolve,reject) => {
        pending.set(frame.id, {frame,sent:false,verify,resolve,reject});
        const timer = setTimeout(expire,frame.expires-now()+1);
        timer.unref();
      });
    },
  };
}

export function createExecutor(
  channel: Channel, send: Transport, root: string, kinds: Kind[],
  compute: (kind: Kind,payload: unknown) => Promise<unknown>, now = Date.now, limit = 5, commit = 'unknown',
) {
  prepare(root);
  const active = new Map<string,Promise<void>>();
  const replies = new Map<string,Frame>();
  let stopping = false;
  const tick = single(async () => {
    const frames = capped([...replies.values()].filter(f => f.expires > now()));
    const heart = channel.seal('heart',{kinds:stopping ? [] : kinds,commit},now()+45_000);
    const res = await send({side:'worker',frames,heart});
    for (const frame of frames) replies.delete(frame.id);
    for (const [id,f] of replies) if (f.expires <= now()) replies.delete(id);
    sweep(root, now());
    for (const frame of res.frames) {
      if (stopping || active.size >= limit) break;
      if (active.has(frame.id) || replies.has(frame.id)) continue;
      const task = channel.open('job',frame,now());
      if (!task || !kinds.includes(task.kind) || !supported.includes(task.kind)) continue;
      const file = pathFor(root,'saved',frame.id);
      const previous = read(file,now());
      if (previous) { replies.set(frame.id,previous); continue; }
      const reject = () => channel.seal('out',{ok:false},frame.expires,frame.id);
      const lock = pathFor(root,'lock',frame.id);
      try { closeSync(openSync(lock,'wx',0o600)); }
      catch (e: any) {
        if (e.code !== 'EEXIST') throw e;
        // Interrupted after starting: never spend again on the same request.
        if (now() >= frame.expires-15_000) replies.set(frame.id,reject());
        continue;
      }
      const run = async () => {
        let reply: Frame;
        try {
          // Leave enough time to stop the CLI and return the receipt before Mini releases its slot.
          const budget = task.kind === 'meeting' ? 600_000 : task.kind === 'enrich' ? 90_000 : 180_000;
          if (!task.probe && frame.expires-now() < budget + 15_000) throw Error('too late');
          const value = task.probe === true ? { pong: task.payload, kind: task.kind } :
            await compute(task.kind,task.payload);
          reply = channel.seal('out',{ok:true,value},frame.expires,frame.id);
        } catch { reply = reject(); }
        store(file,reply);
        replies.set(frame.id,reply);
      };
      active.set(frame.id,run().catch(() => {}).finally(() => { active.delete(frame.id); }));
    }
  });
  return {
    tick, busy: () => active.size > 0 || replies.size > 0, drain: () => Promise.all(active.values()),
    async shutdown() {
      stopping = true;
      await Promise.all(active.values());
      // An existing poll may already be in flight. Publish an empty capability set after it.
      await tick().catch(() => {});
      for (let n=0; n < 16; n++) {
        await tick();
        if (!replies.size) break;
      }
    },
  };
}
