// Codex Provider — 通过本地 Codex CLI (`codex exec`) 调用 OpenAI Codex 模型
//
// 复用用户本机的 codex 登录态（ChatGPT OAuth / API key），无需额外密钥。
// 典型用法：meeting-notes run 显式指定 provider='codex'（params.provider 覆盖）。
//
//   codex exec -s read-only --skip-git-repo-check --color never \
//     -o <tmpfile> [-m <model>] -C <tmpdir> -   ← prompt 从 stdin 读入
//
// 产物：`--output-last-message` 写最终回复到文件，绕开 stdout 的 JSONL 事件流
// 与 MCP transport 报错噪音。`tokens used` 从 stdout 尾部粗略解析（总计）。

import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LLMProvider } from './base';
import { GenerationParams, GenerationResult } from '../types/index.js';

const CODEX_BIN = process.env.CODEX_CLI_BIN?.trim() || 'codex';
/** 单次生成超时；大 prompt（会议纪要 oneshot 16k tokens 输出）走 10 分钟 */
const CODEX_TIMEOUT_MS =
  parseInt(process.env.CODEX_TIMEOUT_MS ?? '', 10) || 600_000;

/** Codex CLI 是否可用（boot 时注册前调用一次，结果缓存） */
let availabilityCache: boolean | null = null;
export function codexCliAvailable(): boolean {
  if (availabilityCache !== null) return availabilityCache;
  try {
    const r = spawnSync(CODEX_BIN, ['--version'], { timeout: 10_000 });
    availabilityCache = r.status === 0;
  } catch {
    availabilityCache = false;
  }
  return availabilityCache;
}

export class CodexProvider extends LLMProvider {
  private bin: string;

  constructor(bin: string = CODEX_BIN) {
    // name='codex' · 无 apiKey（复用本机登录态）· 无 baseUrl（CLI 自带）
    super('codex', 'cli-based', undefined);
    this.bin = bin;
  }

  async generate(
    prompt: string,
    params?: GenerationParams
  ): Promise<GenerationResult> {
    const model = params?.model?.trim() || process.env.CODEX_MODEL?.trim() || undefined;
    const workDir = await mkdtemp(path.join(tmpdir(), 'codex-mn-'));
    // -C 隔离 cwd：避免 codex 把项目 AGENTS.md / 仓库文件读进上下文
    const outFile = path.join(workDir, 'last-message.txt');

    const args = [
      'exec',
      '-s', 'read-only',
      '--skip-git-repo-check',
      '--color', 'never',
      '-C', workDir,
      '-o', outFile,
    ];
    if (model) args.push('-m', model);
    args.push('-'); // prompt 从 stdin 读

    try {
      const cliStdout = await new Promise<string>((resolve, reject) => {
        const proc = spawn(this.bin, args, {
          stdio: ['pipe', 'pipe', 'pipe'],
          env: process.env,
        });
        let stdout = '';
        let stderr = '';
        let settled = false;

        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          proc.kill('SIGKILL');
          reject(new Error(`Codex CLI timeout after ${CODEX_TIMEOUT_MS}ms`));
        }, CODEX_TIMEOUT_MS);

        proc.stdout.on('data', (d) => { stdout += d; });
        proc.stderr.on('data', (d) => { stderr += d.length < 400 ? d : ''; });

        proc.stdin.on('error', () => {/* EPIPE 时以退出码为准 */});
        proc.stdin.write(prompt);
        proc.stdin.end();

        proc.on('error', (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Codex spawn failed: ${err.message}`));
        });
        proc.on('close', (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (code !== 0) {
            reject(new Error(`Codex CLI exit ${code}: ${stderr.slice(-400) || 'no stderr'}`));
            return;
          }
          resolve(stdout);
        });
      });

      // 最终回复从 output 文件读取
      let text = '';
      try {
        text = (await readFile(outFile, 'utf8')).trim();
      } catch {
        throw new Error('Codex CLI produced no output file (last-message missing)');
      }
      if (!text) throw new Error('Codex CLI returned empty content');

      // stdout 尾部 "tokens used / 5,443" 粗略记账（总计）
      let totalTokens = 0;
      const m = cliStdout.match(/tokens used\s*\n?\s*([\d,]+)/i);
      if (m) totalTokens = parseInt(m[1].replace(/,/g, ''), 10) || 0;

      return {
        content: text,
        model: model ?? 'codex-default',
        usage: {
          inputTokens: 0,
          outputTokens: totalTokens,
        },
      };
    } finally {
      rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async embed(_text: string): Promise<number[]> {
    throw new Error('Codex provider does not support embeddings.');
  }

  async checkHealth(): Promise<boolean> {
    return codexCliAvailable();
  }

  getAvailableModels(): string[] {
    return [process.env.CODEX_MODEL?.trim() || 'codex-default'];
  }
}
