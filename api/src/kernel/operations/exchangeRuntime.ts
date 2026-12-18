import { spawn } from 'node:child_process';
import { packetLimit, supported, type Target, type Kind, type Transport } from './computeExchange.js';

export function exchangeTargetId(value?: string): Target {
  if (value !== 'volcano-beijing' && value !== 'laptop-worker') throw Error('unapproved exchange node');
  return value;
}

export function parseKinds(target: Target, raw?: string) {
  const kinds = [...new Set(raw?.split(',') ?? [])] as Kind[];
  if (!kinds.length || kinds.some(k => !supported.includes(k) || (target === 'laptop-worker' && k !== 'meeting')) ||
      kinds.includes('art') !== kinds.includes('infographic')) throw Error('unsupported exchange scope');
  return kinds;
}

export function connectionArgs(target: Target, side: 'mini' | 'worker', identity?: string) {
  return [
    '-F', '/dev/null', '-T', '-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
    '-o','ConnectTimeout=6','-o','ServerAliveInterval=5','-o','ServerAliveCountMax=2',
    '-o','ClearAllForwardings=yes','-o','ControlMaster=no','-o','ControlPath=none',
    ...(identity ? ['-o','IdentitiesOnly=yes','-i',identity] : []),
    'root@14.103.101.18',
    '/usr/bin/node /runweb/content-pipeline/compute-exchange/relay.cjs ' + exchangeTargetId(target) + ' ' + side,
  ];
}

export function sshTransport(target: Target, side: 'mini' | 'worker', identity?: string): Transport {
  return msg => new Promise((resolve,reject) => {
    if (msg.side !== side || (side === 'worker' && target !== 'laptop-worker')) throw Error('invalid exchange role');
    const data = JSON.stringify(msg);
    if (Buffer.byteLength(data) > packetLimit) throw Error('request too large');
    const child = spawn('/usr/bin/ssh',connectionArgs(target,side,identity), {
      env: {}, stdio:['pipe','pipe','ignore'], timeout:35_000, killSignal:'SIGKILL',
    });
    const fail = () => reject(Error('exchange unavailable'));
    let bytes = 0;
    const chunks: Buffer[] = [];
    child.stdout.on('data',(chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > packetLimit) child.kill('SIGKILL');
      else chunks.push(chunk);
    });
    child.on('error',fail);
    child.stdin.on('error',fail);
    child.on('close',code => {
      if (code !== 0 || bytes > packetLimit) return fail();
      try {
        const reply = JSON.parse(Buffer.concat(chunks).toString());
        if (!Array.isArray(reply?.frames) || reply.frames.length > 16) return fail();
        resolve(reply);
      } catch { fail(); }
    });
    child.stdin.end(data);
  });
}

export function schedulePump(
  agent: { tick(): Promise<void>; busy(): boolean },
  status?: (ok: boolean) => void,
  local = false,
) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  let failures = 0;
  const run = async () => {
    try { await agent.tick(); failures = 0; }
    catch { failures = Math.min(4, failures+1); }
    status?.(!failures);
    // Schedule from completion, not start. A bad connection can never stack up children.
    const wait = failures ? 1000 * 2**failures : local ? 1000 : agent.busy() ? 2000 : 8000;
    if (!stopped) timer = setTimeout(run,wait);
  };
  void run();
  return () => { stopped = true; clearTimeout(timer); };
}
