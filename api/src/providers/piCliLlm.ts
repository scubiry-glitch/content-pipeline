import { withBellaModelSlot } from '../kernel/operations/accountSlots.js';
import { piBellaEnv } from './piBellaEnv.js';
// pi CLI（`pi -p`）作为普通 LLM provider —— staged 的 LLM 引擎（MN_STAGED_LLM=pi-cli）
//
// 为什么：2026-12-15 用户决策——本机跑的会议分析优先用 pi（bella / GLM-5.3-Flash，与 API 主通道
// 一致，凭 ~/.pi/agent/auth.json，无需 ANTHROPIC_* 网关变量）；claude CLI 降为兜底，
// 其 429 → Bella DeepSeek latch 政策原样保留（本 provider 只负责"pi 优先"这一层）。
//
// headless 契约（pi 1.7.0 实测）：
//   - prompt 走 stdin；system + 共享前缀写临时文件经 --append-system-prompt 注入（可命中前缀缓存）
//   - --mode json：事件流逐行 JSON，最后一条 assistant message_end 携带 content[].text 与
//     usage{input,output,cacheRead,cacheWrite}（缓存读写在 input 之外单列）
//   - 网关错误：非零退出，stderr 行首裸露 429/529 状态码（detectGatewayStatus 已加锚定）；
//     部分错误形态会挂住（如模型不存在）→ 依赖本层超时 SIGKILL，绝无限等
//   - 隔离：--no-session/--no-tools/--no-mcp/--no-skills/--no-extensions/--no-prompt-templates/
//     --no-context-files/--no-themes/--no-approve；不传 --thinking（实测 glm-5.3-flash 在 pi 下
//     --thinking off 返回空正文，MN_STAGED_PI_THINKING 显式设置时才透传）
//   - 环境变量：PI_CLI_BIN（默认 pi）、PI_CLI_PROVIDER / PI_PROVIDER（默认 bella）、
//     MN_STAGED_PI_MODEL（默认 PI_MODEL，再默认 GLM-5.3-Flash）、MN_STAGED_PI_TIMEOUT_MS（默认 600000）、
//     MN_CLI_429_RETRIES / MN_CLI_429_BACKOFF_MS（与 claude-cli 共用）
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LLMProvider } from './base';
import { GenerationParams, GenerationResult } from '../types/index.js';
import { normalizeAnthropicUsage } from './claude.js';
import { claudeCli429RetrySettings } from '../config/claudeCliRetry.js';
import { piCliConcurrency, piCliBin, piCliChildEnv, piCliFallbackModel, piCliProvider, piCliThinking, piCliTimeoutMs } from '../config/piCli.js';
import { stderrTail, type ClaudeCliExecResult } from './claudeCliLlm.js';
import {
  ARCHIVE_PRIMARY_MODEL,
  archivePolicyApplies,
  archiveLatchSwitched,
  currentRunArchive,
  detectGatewayStatus,
  latchMarkSwitched,
  noteFallbackSwitch,
  noteModelUsage,
} from '../lib/archiveBatch.js';

export type PiCliExec = (
  bin: string,
  args: string[],
  stdin: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
) => Promise<ClaudeCliExecResult | string>;

const ISOLATION_FLAGS = [
  '--no-session', '--no-tools', '--no-mcp', '--no-skills', '--no-extensions',
  '--no-prompt-templates', '--no-context-files', '--no-themes', '--no-approve',
];

const defaultExec: PiCliExec = (bin, args, stdin, env, timeoutMs) =>
  new Promise((resolve, reject) => {
    const cwd = env.MN_PI_BELLA_TOKEN ? env.PI_CODING_AGENT_DIR : undefined;
    const child = spawn(bin, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let timedOut = false;
    let stdinFailed = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    // An early provider failure can close stdin during a large write. Keep the slot until close.
    child.stdin.on('error', () => { stdinFailed = true; });
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`pi CLI timeout ${timeoutMs}ms`));
      if (stdinFailed && code === 0) return reject(new Error('pi CLI stdin failed'));
      // 非 0 退出也不再 reject：由 generate() 统一解析（429/529 识别需要 stderr/stdout 尾部）
      resolve({ code, stdout: out, stderr: err });
    });
    child.stdin.end(stdin);
  });

let active = 0;
const waiting: Array<() => void> = [];

async function withPiSlot<T>(run: () => Promise<T>): Promise<T> {
  if (active >= piCliConcurrency()) await new Promise<void>(resolve => waiting.push(resolve));
  else active++;
  try {
    return await run();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

const quotaCode = /"code"\s*:\s*"?1302\b/;

interface PiEvents {
  quota: boolean;
  failed: boolean;
  gateway: '429' | '529' | null;
  text: string | null;
  usage: Record<string, number> | null;
  model: string | null;
  aborted: boolean;
}

/** 解析 --mode json 事件流：取最后一条 assistant message_end 的正文/用量/模型，及 aborted 标记 */
export function parsePiEvents(stdout: string): PiEvents | null {
  let found: PiEvents | null = null;
  let aborted = false;
  for (const line of String(stdout ?? '').split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let j: any;
    try { j = JSON.parse(s); } catch { continue; }
    if (!j || typeof j !== 'object') continue;
    if (j.type === 'agent_settled' && j.aborted === true) aborted = true;
    if (j.type !== 'message_end' || j.message?.role !== 'assistant') continue;
    const c = j.message.content;
    const text = typeof c === 'string' ? c
      : Array.isArray(c) ? c.filter((b: any) => b && b.type === 'text').map((b: any) => String(b.text ?? '')).join('')
      : '';
    const failed = j.message.stopReason === 'error';
    found = {
      failed,
      quota: failed && quotaCode.test(String(j.message.errorMessage ?? "")),
      gateway: failed ? detectGatewayStatus(String(j.message.errorMessage ?? '')) : null,
      text: text || null,
      usage: j.message.usage && typeof j.message.usage === 'object' ? j.message.usage : null,
      model: typeof j.message.model === 'string' && j.message.model.trim() ? j.message.model.trim() : null,
      aborted,
    };
  }
  if (found) found.aborted = aborted;
  return found;
}

export class PiCliLLMProvider extends LLMProvider {
  private exec: PiCliExec;
  /** 运行日志注入点：默认 noop（providers 不新增 console；接线处传 console.warn） */
  private log: (msg: string) => void;
  /** 兜底：claude CLI provider（自带 429 → Bella DeepSeek latch 政策） */
  private fallback?: ClaudeCliFallback;

  constructor(opts: { exec?: PiCliExec; log?: (msg: string) => void; fallback?: ClaudeCliFallback } = {}) {
    super('pi-cli', 'api-key');
    this.exec = opts.exec ?? defaultExec;
    this.log = opts.log ?? (() => {});
    this.fallback = opts.fallback;
  }

  private retrySettings() {
    return claudeCli429RetrySettings();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** pi 走 bella/GLM：glm 系模型原样透传，其余用 MN_STAGED_PI_MODEL（默认 PI_MODEL，再默认 GLM-5.3-Flash） */
  private model(params?: GenerationParams): string {
    const m = params?.model?.trim();
    if (m && /^glm/i.test(m)) return m;
    return piCliFallbackModel();
  }

  private piProvider(): string {
    return piCliProvider();
  }

  private callOnce(
    model: string,
    prompt: string,
    params: GenerationParams | undefined,
  ): Promise<{ res: ClaudeCliExecResult; j: PiEvents | null; pooled: boolean }> {
    const prefix = params?.cachePrefix;
    const usePrefix = !!prefix && prompt.startsWith(prefix);
    const system = [params?.systemPrompt ?? '', usePrefix ? prefix! : ''].filter(Boolean).join('\n\n');
    const stdin = usePrefix ? prompt.slice(prefix!.length) : prompt;

    const dir = mkdtempSync(join(tmpdir(), 'mn-pi-cli-'));
    try {
      const provider = this.piProvider();
      const args = ['-p', '--mode', 'json', ...ISOLATION_FLAGS,
        // 默认不传 --thinking：实测 glm-5.3-flash 在 pi 下 --thinking off 会返回空正文；
        // MN_STAGED_PI_THINKING 显式设置时才透传（off/minimal/low/...）
        ...(piCliThinking() ? ['--thinking', piCliThinking()!] : []),
        '--provider', provider, '--model', model];
      if (system) {
        const f = join(dir, 'system.txt');
        writeFileSync(f, system);
        args.push('--append-system-prompt', f);
      }
      const timeout = piCliTimeoutMs();
      return withBellaModelSlot(provider, model, async credential => {
        const env = credential ? piBellaEnv(dir, model, credential.token, credential.baseUrl) : piCliChildEnv();
        let o: Awaited<ReturnType<PiCliExec>>;
        try {
          o = await this.exec(piCliBin(), args, stdin || ' ', env, timeout);
        } catch (error) {
          if (!credential) throw error;
          if (!String((error as Error)?.message).startsWith('pi CLI timeout')) throw new Error('pi CLI process failed');
          // A timeout follows the single empty-response retry, never a batch model switch.
          o = { code: null, stdout: '', stderr: '' };
        }
        const res = typeof o === 'string' ? { code: 0, stdout: o, stderr: '' } : o;
        return { res, j: parsePiEvents(res.stdout), pooled: !!credential };
      }, ({ res, j }) => {
        if (res.code === 0 && j?.text?.trim() && !j.failed && !j.aborted) return false;
        const surf = this.errorSurface(res.code, res.stderr, res.stdout, j);
        return !!detectGatewayStatus(surf) || quotaCode.test(surf) || surf.includes('account_quota')
          || (!surf.trim() && !j?.failed && !j?.text?.trim());
      }).finally(() => rmSync(dir, { recursive: true, force: true }));
    } catch (e) {
      rmSync(dir, { recursive: true, force: true });
      return Promise.reject(e);
    }
  }

  /** 结构化错误面：非零退出时 stderr + stdout 尾部（网关 JSON 错误可能落在 stdout；此时无成功正文） */
  private errorSurface(code: number | null, stderr: string, stdout: string, j: PiEvents | null): string {
    const parts: string[] = [];
    if (code !== 0 && code !== null) {
      if (stderr) parts.push(stderr);
      const tail = String(stdout ?? '').split('\n').filter((l) => l.trim()).slice(-1)[0];
      // 事件中可能含有用户原文，不能扫描整行寻找状态码。
      if (tail) {
        try {
          const payload = JSON.parse(tail);
          if (!payload?.type && String(payload?.error?.code) === '1302') parts.push('account_quota');
          if (!payload?.type && payload?.error && [429, 529].includes(payload.status)) {
            parts.push('gw_status=' + payload.status);
          }
        } catch {
          if (/^\s*(429|529)(?:\s|$)/.test(tail)) parts.push(tail.slice(0, 400));
        }
      }
    }
    if (j?.quota) parts.push('account_quota');
    if (j?.gateway) parts.push('gw_status=' + j.gateway);
    if (code === 0 && (j?.failed || !j?.text?.trim()) && stderr) parts.push(stderr);
    if (j?.aborted) parts.push('Request aborted');
    return parts.join('\n');
  }

  private async attemptOnce(model: string, prompt: string, params: GenerationParams | undefined) {
    const { res, j, pooled } = await withPiSlot(() => this.callOnce(model, prompt, params));
    const surf = this.errorSurface(res.code, res.stderr, res.stdout, j);
    const gw = detectGatewayStatus(surf);
    const gateway = gw ? ` (HTTP ${gw})` : '';
    if (pooled && res.code === null) {
      return { ok: false as const, model, j, surf, error: new Error('pi CLI 中断或超时') };
    }
    if (res.code !== 0) {
      return { ok: false as const, model, j, surf,
        error: new Error(`pi CLI exit ${res.code}${gateway}${pooled ? '' : stderrTail(res.stderr)}`) };
    }
    if (j?.aborted) {
      return { ok: false as const, model, j, surf,
        error: new Error(`pi CLI 调用被中止 (aborted)${gateway}`) };
    }
    if (j?.failed) {
      return { ok: false as const, model, j, surf, error: new Error('pi CLI 返回错误' + gateway) };
    }
    if (!j) {
      return { ok: false as const, model, j, surf,
        error: new Error('pi CLI 缺少 assistant 正文或输出不是合法 JSON') };
    }
    if (!j.text?.trim()) {
      return { ok: false as const, model, j, surf,
        error: new Error('pi CLI 结果正文为空') };
    }
    return { ok: true as const, model, j, surf: '', error: null };
  }

  /** 单模型调用 + 网关 429/529 指数退避重试（与 claude-cli 同参：MN_CLI_429_RETRIES / MN_CLI_429_BACKOFF_MS） */
  private async attemptWithBackoff(model: string, prompt: string, params: GenerationParams | undefined) {
    const { retries, backoffMs, capMs } = this.retrySettings();
    let out = await this.attemptOnce(model, prompt, params);
    let retried = 0;
    for (;;) {
      if (out.ok || retried >= retries) return out;
      const gw = detectGatewayStatus(out.surf);
      // 空输出可能是传输中断，仅允许一次同模型重试，不能据此切换批次。
      const quota = quotaCode.test(out.surf) || out.surf.includes('account_quota');
      const silent = !out.surf.trim() && !out.j?.failed && !out.j?.text?.trim();
      if (!gw && (retried || !(quota || silent))) return out;
      retried++;
      const delayMs = Math.min(capMs, backoffMs * 3 ** (retried - 1));
      const reason = gw ? '网关 ' + gw : quota ? '账户限制' : '无有效输出';
      this.log(`[pi-cli] ${model} ${reason}，退避 ${delayMs}ms 后重试 ${retried}/${gw ? retries : 1}`);
      await this.sleep(delayMs);
      out = await this.attemptOnce(model, prompt, params);
    }
  }

  async generate(prompt: string, params?: GenerationParams): Promise<GenerationResult> {
    const runId = currentRunArchive()?.runId;
    const requested = this.model(params);
    const policyActive = archivePolicyApplies();

    // 批次 latch 已切换（本批主模型被限流过）→ 不再撞 pi 的 GLM，直接走 claude 兜底（其内部直连 DeepSeek）
    if (this.fallback && policyActive && archiveLatchSwitched() && requested === ARCHIVE_PRIMARY_MODEL) {
      this.log('[pi-cli] 批次 latch 已切换 → 兜底 claude-cli（直连 fallback 模型）');
      return this.fallback.generate(prompt, params);
    }

    const out = await this.attemptWithBackoff(requested, prompt, params);
    if (!out.ok) {
      const gw = detectGatewayStatus(out.surf);
      if (gw && policyActive && requested === ARCHIVE_PRIMARY_MODEL) {
        // 并发安全（单进程同步段）：先记 latch 再计数，多路并发只切一次
        latchMarkSwitched(gw);
        if (runId) noteFallbackSwitch(runId, gw);
        if (this.fallback) {
          this.log(`[pi-cli] ${requested} 网关 ${gw} 退避耗尽 → 批次切换，兜底 claude-cli`);
          return this.fallback.generate(prompt, params);
        }
      } else if (this.fallback) {
        this.log(`[pi-cli] ${out.error.message} → 兜底 claude-cli`);
        return this.fallback.generate(prompt, params);
      }
      throw out.error;
    }

    // 实际执行模型只在 pi 事件明确上报时记入 Bella 回执（不把请求模型冒充执行模型）
    if (out.j!.model && runId && policyActive) noteModelUsage(runId, out.j!.model);
    return {
      content: out.j!.text!,
      model: out.j!.model ?? out.model,
      usage: out.j!.usage
        ? normalizeAnthropicUsage({
            input_tokens: out.j!.usage.input,
            output_tokens: out.j!.usage.output,
            cache_read_input_tokens: out.j!.usage.cacheRead,
            cache_creation_input_tokens: out.j!.usage.cacheWrite,
          })
        : undefined,
    };
  }

  async embed(_text: string): Promise<number[]> {
    throw new Error('PiCliLLMProvider: embedding 不支持');
  }

  async checkHealth(): Promise<boolean> {
    return true;
  }

  getAvailableModels(): string[] {
    return [piCliFallbackModel()];
  }
}

/** 兜底provider 的最小接口（真实注入为 ClaudeCliLLMProvider，测试可注入桩） */
export interface ClaudeCliFallback {
  generate(prompt: string, params?: GenerationParams): Promise<GenerationResult>;
}
