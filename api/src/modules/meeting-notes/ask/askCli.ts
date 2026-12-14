// 「问」与研讨共用：本进程的 Claude CLI 并发名额，以及一次无会话、无工具的流式调用。
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeCliOAuthEnv } from '../runs/claudeCliRunner.js';

let running = 0;

/** 名额已满返回 false（路由回 429）；拿到后必须 releaseAskSlot */
export function tryAcquireAskSlot(limit: number): boolean {
  if (running >= limit) return false;
  running += 1;
  return true;
}

export function releaseAskSlot(): void {
  running = Math.max(0, running - 1);
}

export interface AskCliResult { code: number; stderr: string; spawnError: string | null }

/** 跑一次 CLI：system 走文件、stdin 走管道，stdout 按行回调；signal 中止时结束进程 */
export async function runAskCli(opts: {
  bin: string; model: string; timeoutMs: number; system: string; stdin: string;
  onLine: (line: string) => void; signal?: AbortSignal;
}): Promise<AskCliResult> {
  const dir = await mkdtemp(join(tmpdir(), 'mn-discuss-'));
  try {
    const sysFile = join(dir, 'system.txt');
    await writeFile(sysFile, opts.system, 'utf8');
    const args = [
      '-p', '--output-format', 'stream-json', '--include-partial-messages', '--verbose',
      '--max-turns', '1', '--model', opts.model,
      '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
      '--system-prompt-file', sysFile,
    ];
    // cwd 设为临时目录：不读本仓库 CLAUDE.md
    const proc = spawn(opts.bin, args, { cwd: dir, env: claudeCliOAuthEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    const kill = () => { try { proc.kill('SIGTERM'); } catch { /* gone */ } };
    opts.signal?.addEventListener('abort', kill, { once: true });
    const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* gone */ } }, opts.timeoutMs);
    proc.stdin.end(opts.stdin);
    let buf = '';
    proc.stdout.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      let nl = buf.indexOf('\n');
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) opts.onLine(line);
        nl = buf.indexOf('\n');
      }
    });
    let stderr = '';
    proc.stderr.on('data', (c: Buffer) => { stderr += c.toString('utf8'); });
    let spawnError: string | null = null;
    const code: number = await new Promise((res) => {
      proc.on('error', (e) => { spawnError = e.message; res(-1); });
      proc.on('close', (c) => res(c ?? -1));
    });
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', kill);
    return { code, stderr, spawnError };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => { /* ignore */ });
  }
}

/** CLI 失败时给用户看的一句话 */
export function cliFailure(r: AskCliResult): string {
  if (/429|rate.?limit|overloaded|529/i.test(r.stderr)) return '模型额度繁忙，请稍后再试';
  if (r.spawnError) return `无法启动 Claude CLI（${r.spawnError}）`;
  return `claude exit ${r.code}${r.stderr ? `: ${r.stderr.slice(0, 300)}` : ''}`;
}
