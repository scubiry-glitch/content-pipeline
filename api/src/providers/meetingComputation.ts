// Remote side. No database, routing, retry state or application services.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bellaClaudeWrapper } from '../config/modelSlots.js';
import { openBella, readBellaMaster } from '../kernel/operations/bellaVault.js';
import { fallback, meetingJob, meetingUsage, primary, type MeetingReceipt } from './meetingProtocol.js';

type Result = { code: number | null; stdout: string; stderr: string };
type Execute = (
  bin: string, args: string[], input: string, env: NodeJS.ProcessEnv, timeoutMs: number,
) => Promise<Result>;

const runWrapper: Execute = (bin, args, input, env, timeoutMs) => new Promise((resolve, reject) => {
  const child = spawn(bin, args, { cwd: env.TMPDIR, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const stop = () => {
    // The wrapper starts Claude as a child. Stop the whole group before releasing the slot.
    if (child.pid) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    }
  };
  const timer = setTimeout(stop, timeoutMs);
  let stdout = '';
  let stderr = '';
  let failed = false;
  child.once('error', () => { failed = true; });
  child.stdin.on('error', () => { failed = true; });
  child.stdout.setEncoding('utf8').on('data', (data: string) => {
    stdout += data;
    if (stdout.length > 16_777_216) { failed = true; stop(); }
  });
  child.stderr.setEncoding('utf8').on('data', (data: string) => { stderr = (stderr + data).slice(-65_536); });
  child.once('close', code => {
    clearTimeout(timer);
    if (code === null || (failed && code === 0)) reject(Error('Meeting CLI unavailable'));
    else resolve({ code, stdout, stderr });
  });
  child.stdin.end(input);
});

// Only gateway diagnostics can trip the persistent batch switch. Never scan a success body.
function gatewayFailure(diagnostic: string): '429' | '529' | undefined {
  for (const raw of diagnostic.split(/\r?\n/)) {
    const line = raw.trim();
    const match = /^(?:HTTP(?: status|\/\d(?:\.\d)?)?[: ]+|API Error:\s*|\[claude-cli-wrapper\] gw_status=)(429|529)(?=\s|$)/i.exec(line);
    if (match) return match[1] as '429' | '529';
    if (!line.startsWith('{')) continue;
    try {
      const data = JSON.parse(line);
      if (data?.error && (data.status === 429 || data.status === 529)) return data.status === 429 ? '429' : '529';
    } catch { /* no structured status */ }
  }
}

function receipt({ code, stdout, stderr }: Result, model: typeof primary | typeof fallback, token?: string): MeetingReceipt {
  let parsed;
  try { parsed = JSON.parse(stdout); } catch { parsed = null; }
  // The approved wrapper normalizes the event stream to its final result.
  const error = parsed?.type === 'error' || parsed?.is_error === true || String(parsed?.subtype ?? '').startsWith('error_');
  if (code !== 0 || error) {
    const diagnostic = typeof parsed?.result === 'string' && parsed?.is_error === true ? parsed.result.trim().split(/\r?\n/, 1)[0] : '';
    const surface = [code !== 0 ? stderr : '', diagnostic, error && parsed?.error ? JSON.stringify(parsed) : ''].join('\n');
    const reason = gatewayFailure(surface) || (/"code"\s*:\s*"?1302\b/.test(surface) ? 'quota' : 'failed');
    return { ok: false, reason };
  }
  if (typeof parsed?.result !== 'string' || !parsed.result.trim()) return { ok: false, reason: 'empty' };
  if (token && parsed.result.includes(token)) return { ok: false, reason: 'failed' };
  const models = Object.entries(parsed.modelUsage ?? {});
  if (models.length !== 1 || Array.isArray(parsed.modelUsage)) return { ok: false, reason: 'failed' };
  const [name, counters] = models[0];
  const observed = name.toLowerCase();
  if (observed !== model || !counters || typeof counters !== 'object' || Array.isArray(counters)) {
    return { ok: false, reason: 'failed' };
  }
  const modelUsage = observed === primary ? { [primary]: {} } : { [fallback]: {} };
  const usage = meetingUsage.safeParse(parsed.usage ?? {});
  if (!usage.success) return { ok: false, reason: 'failed' };
  return { ok: true, content: parsed.result, modelUsage, usage: usage.data };
}

export async function executeMeetingComputation(
  workspaceId: string, payload: unknown, env: NodeJS.ProcessEnv, execute: Execute = runWrapper,
): Promise<MeetingReceipt> {
  const parsed = meetingJob.safeParse(payload);
  const wrapper = bellaClaudeWrapper(env);
  if (!parsed.success || !wrapper || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(workspaceId)) {
    throw Error('Meeting computation denied');
  }
  const job = parsed.data;
  if (job.model === fallback && job.archiveBatchId !== env.MN_ARCHIVE_BATCH_ID?.trim()) {
    throw Error('Meeting fallback denied');
  }
  const child: NodeJS.ProcessEnv = { MN_MEETING_EXCHANGE: '1' };
  for (const name of ['HOME', 'PATH', 'LANG', 'LC_ALL', 'CLAUDE_CLI_REAL_BIN', 'MAX_THINKING_TOKENS']) {
    if (env[name]) child[name] = env[name];
  }
  if (job.model === primary && job.account) {
    if (!env.MN_BELLA_KEY_FILE) throw Error('Meeting account unavailable');
    const master = readBellaMaster(env.MN_BELLA_KEY_FILE);
    try {
      const sealed = Buffer.from(job.account.sealed, 'base64');
      child.MN_BELLA_SLOT_TOKEN = openBella(master, workspaceId, job.account.id, sealed).uuid;
    } finally { master.fill(0); }
  }
  const dir = mkdtempSync(join(tmpdir(), 'mn-remote-'));
  try {
    child.TMPDIR = dir;
    const args = ['-p', '--output-format', 'json', '--max-turns', '1', '--model', job.model,
      '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence'];
    if (job.system) {
      const path = join(dir, 'system.txt');
      writeFileSync(path, job.system, { mode: 0o600, flag: 'wx' });
      args.push('--system-prompt-file', path);
    }
    const timeout = Number(env.MN_STAGED_CLAUDE_TIMEOUT_MS ?? 600_000);
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2_147_483_647) throw Error();
    const out = await execute(wrapper, args, job.prompt, child, timeout);
    return receipt(out, job.model, child.MN_BELLA_SLOT_TOKEN);
  } catch {
    throw Error('Meeting CLI unavailable');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
