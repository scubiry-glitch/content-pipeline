import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Reader } from '../modules/meeting-notes/memory/relationJudgment.js';

// No provider fallback. Model weights and Python environment must already exist locally.
export async function withLocalReader<T>(work: (ask: Reader) => Promise<T>) {
  const home = homedir();
  const proc = spawn(
    join(home, '.cache/adr008-business/venv/bin/python'),
    ['-I', join(process.cwd(), 'src/scripts/relations-mlx.py')],
    {
      env: { HOME: home, PATH: '/usr/bin:/bin', PYTHONUTF8: '1' },
      stdio: ['pipe', 'pipe', 'ignore'],
    },
  );
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  proc.on('error', () => proc.stdout.destroy());
  proc.stdin.on('error', () => proc.stdout.destroy());
  let calls = 0,
    chars = 0;
  const ask: Reader = async (system, packet) => {
    const body = JSON.stringify([system, packet]);
    calls++;
    chars += body.length;
    const timeout = setTimeout(() => proc.kill('SIGKILL'), 180000);
    try {
      proc.stdin.write(body + '\n');
      const r = await lines.next();
      if (r.done) throw Error('Local model unavailable');
      return JSON.parse(r.value);
    } finally {
      clearTimeout(timeout);
    }
  };
  try {
    const result = await work(ask);
    return { calls, chars, result };
  } finally {
    proc.stdin.end();
    proc.kill();
  }
}
