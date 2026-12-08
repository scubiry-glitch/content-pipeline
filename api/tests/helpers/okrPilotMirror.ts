// The SSH transport exposes only the caller's single-KR origin on loopback.
// The same mirror process stays alive for every read within the callback.
import { spawn, execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
type Page = { code: number; body: string; cache: string | null };
type ReadPage = (token?: string, method?: string) => Promise<Page>;

export async function withOkrPilotMirror(origin: string, workspace: string,
  run: (read: ReadPage) => Promise<void>, sshHost = process.env.OKR_PILOT_SSH) {
  const source = await readFile('../onekeydeploy/okr-pilot-mirror.mjs', 'utf8');
  const dir = await mkdtemp(join(tmpdir(), 'okr-pilot-'));
  const ssh = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=7', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ExitOnForwardFailure=yes', '-S', join(dir, 'ssh')];
  let master: ReturnType<typeof spawn> | undefined;
  let masterExit: Promise<unknown> | undefined;
  try {
    if (sshHost) {
      if (!/^[\w.@-]+$/.test(sshHost) || sshHost.startsWith('-')) throw Error('Invalid SSH target');
      master = spawn('ssh', [...ssh, '-MNT', sshHost], {stdio:'ignore'});
      masterExit = new Promise(resolve => { master!.once('error', resolve); master!.once('close', resolve); });
      const deadline = Date.now() + 15000;
      for (;;) {
        try { await exec('ssh', [...ssh, '-O', 'check', sshHost]); break; }
        catch {
          if (master.exitCode !== null || Date.now() > deadline) throw Error('SSH control connection unavailable');
          await delay(100);
        }
      }
      const { stdout } = await exec('ssh', [...ssh, '-O', 'forward', '-R',
        '127.0.0.1:0:127.0.0.1:' + new URL(origin).port, sshHost]);
      const port = stdout.trim();
      if (!/^\d{1,5}$/.test(port)) throw Error('Missing allocated SSH port');
      const sockets = await exec('ssh', [...ssh, sshHost, 'ss -H -lnt ' + quote('sport = :' + port)]);
      const binds = sockets.stdout.trim().split('\n').map(line => line.trim().split(/\s+/)[3]);
      if (!binds.length || binds.some(bind => bind !== '127.0.0.1:' + port)) throw Error('Expected loopback tunnel');
      origin = 'http://127.0.0.1:' + port;
    }
    // Viewer credentials arrive over stdin. Only public source code appears in argv.
    const program = source + `
      import { createInterface } from 'node:readline';
      const server = await openOkrPilotMirror(${JSON.stringify(origin)}, ${JSON.stringify(workspace)});
      const url = 'http://127.0.0.1:' + server.address().port + '/okr/BK-O2-KR1';
      console.log('ready');
      try {
        for await (const line of createInterface({input: process.stdin})) {
          const { token, method } = JSON.parse(line);
          const r = await fetch(url, { method, headers: token ? {authorization:'Bearer ' + token} : {} });
          console.log(JSON.stringify({code:r.status, body:await r.text(), cache:r.headers.get('cache-control')}));
        }
      } finally { server.close(); server.closeAllConnections(); }`;
    const node = sshHost
      ? spawn('ssh', [...ssh, sshHost, 'node --input-type=module -e ' + quote(program)], { stdio: ['pipe','pipe','inherit'] })
      : spawn(process.execPath, ['--input-type=module', '-e', program], { stdio: ['pipe','pipe','inherit'] });
    const exited = new Promise<number | null>((resolve, reject) => { node.once('error', reject); node.once('close', resolve); });
    const lines = createInterface({ input: node.stdout })[Symbol.asyncIterator]();
    try {
      if ((await lines.next()).value !== 'ready') throw Error('Mirror failed to start');
      await run(async (token, method = 'GET') => {
        node.stdin.write(JSON.stringify({token, method}) + '\n');
        const line = await lines.next();
        if (line.done) throw Error('Mirror closed before returning a page');
        return JSON.parse(line.value) as Page;
      });
    } finally {
      node.stdin.end();
      if (await exited !== 0) throw Error('Mirror process failed');
    }
  } finally {
    try { master?.kill(); await masterExit; }
    finally { await rm(dir, {recursive: true, force: true}); }
  }
}
