// claude CLI（`claude -p`）作为普通 LLM provider —— 给 staged 等多次调用的流水线用
//
// 为什么：2026-12-07 实测 claude CLI（OAuth 直连 Anthropic）的 prompt cache 可靠，但只在缓存断点处命中：
//   - 共享前缀放 user（stdin）里：结尾不同 → 整块失配，只命中 Claude Code 自带系统提示（约 2 万 token）
//   - 共享前缀放进 --system-prompt-file：第 2 次命中 6.46 万 token，单次费用 0.296 → 0.044 美元
// 所以这里把 systemPrompt + cachePrefix 写进 system 文件，prompt 去掉前缀后的部分走 stdin。
// 配合 Stage 3「预热后并行」：第 1 路写缓存，后几路读缓存。
//
// 只在调用方显式指定 provider='claude-cli' 时使用（不进 routing 表）。需要本机装 claude 并已登录（OAuth）。
// 环境变量：CLAUDE_CLI_BIN（默认 claude）、MN_STAGED_CLAUDE_MODEL（默认 sonnet）、
//           MN_STAGED_CLAUDE_TIMEOUT_MS（默认 600000）。

import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LLMProvider } from './base';
import { GenerationParams, GenerationResult } from '../types/index.js';
import { normalizeAnthropicUsage } from './claude.js';

export type ClaudeCliExec = (
  bin: string,
  args: string[],
  stdin: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
) => Promise<string>;

/**
 * 只要一次纯文本回答：--tools "" 关掉全部内置工具、--strict-mcp-config 不加载 MCP、--disable-slash-commands 不加载 skills。
 * 实测（2026-12-07）每次调用的固定开销从 23503 token 降到 1003（--disallowed-tools 只禁用、工具定义仍随请求发送）。
 */
const ISOLATION_FLAGS = ['--tools', '', '--strict-mcp-config', '--disable-slash-commands'];

const defaultExec: ClaudeCliExec = (bin, args, stdin, env, timeoutMs) =>
  new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`claude CLI timeout ${timeoutMs}ms`)); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`claude CLI exit ${code}: ${(err || out).slice(0, 500)}`));
    });
    child.stdin.end(stdin);
  });

/** OAuth 直连：剥掉企业网关变量（同 claudeCliRunner.claudeCliEnv 默认分支） */
function oauthEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ANTHROPIC_BASE_URL;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.ANTHROPIC_API_KEY;
  return env;
}

export class ClaudeCliLLMProvider extends LLMProvider {
  private exec: ClaudeCliExec;

  constructor(opts: { exec?: ClaudeCliExec } = {}) {
    super('claude-cli', 'oauth');
    this.exec = opts.exec ?? defaultExec;
  }

  private model(params?: GenerationParams): string {
    const m = params?.model?.trim();
    if (m && /^(claude|opus|sonnet|haiku)/i.test(m)) return m;
    return process.env.MN_STAGED_CLAUDE_MODEL?.trim() || 'sonnet';
  }

  async generate(prompt: string, params?: GenerationParams): Promise<GenerationResult> {
    const prefix = params?.cachePrefix;
    const usePrefix = !!prefix && prompt.startsWith(prefix);
    const system = [params?.systemPrompt ?? '', usePrefix ? prefix! : ''].filter(Boolean).join('\n\n');
    const stdin = usePrefix ? prompt.slice(prefix!.length) : prompt;
    const model = this.model(params);

    const dir = mkdtempSync(join(tmpdir(), 'mn-claude-cli-'));
    try {
      const args = ['-p', '--output-format', 'json', '--max-turns', '1', '--model', model,
        ...ISOLATION_FLAGS, '--setting-sources', 'project,user'];
      if (system) {
        const f = join(dir, 'system.txt');
        writeFileSync(f, system);
        args.push('--system-prompt-file', f);
      }
      const timeout = Number(process.env.MN_STAGED_CLAUDE_TIMEOUT_MS ?? 600_000);
      const raw = await this.exec(process.env.CLAUDE_CLI_BIN?.trim() || 'claude', args, stdin || ' ', oauthEnv(), timeout);
      let j: any;
      try { j = JSON.parse(raw); } catch { throw new Error('claude CLI 输出不是 JSON'); }
      // Some CLI configurations emit the full event list, including the final result.
      if (Array.isArray(j)) j = j.reverse().find((event) => event?.type === 'result');
      if (!j || typeof j !== 'object') throw new Error('claude CLI 缺少结果对象');
      if (j.is_error) throw new Error(`claude CLI error: ${String(j.result ?? j.subtype ?? 'unknown').slice(0, 300)}`);
      if (typeof j.result !== 'string' || !j.result.trim()) throw new Error('claude CLI 结果正文为空');
      return { content: j.result, model, usage: normalizeAnthropicUsage(j.usage) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async embed(_text: string): Promise<number[]> {
    throw new Error('ClaudeCliLLMProvider: embedding 不支持');
  }

  async checkHealth(): Promise<boolean> {
    return true;
  }

  getAvailableModels(): string[] {
    return ['sonnet', 'opus', 'haiku'];
  }
}
