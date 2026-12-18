import { runMeetingModel, usesMeetingExchange } from './meetingExchange.js';
import { withBellaModelSlot } from '../kernel/operations/accountSlots.js';
import { bellaClaudeWrapper } from '../config/modelSlots.js';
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
//           MN_STAGED_CLAUDE_TIMEOUT_MS（默认 600000）、
//           MN_CLI_429_RETRIES（网关 429/529 退避重试次数，默认 2，0..5）、
//           MN_CLI_429_BACKOFF_MS（退避基数，默认 20000；×3 递增，120s 封顶 → 20s/60s）。
//
// 2026-12-08 归档批次扩展（archiveBatchId，见 lib/archiveBatch.ts）：
//   - 网关真实 429/529（结构化识别：非零退出 stderr、is_error 结果、错误事件字段、
//     wrapper gw_status 标记；成功正文绝不扫描）→ 批次 latch 切换到 Bella DeepSeek
//     V4.1（deepseek-v4.1-flash），当前调用同输入重试一次；后续调用经 latch 直连 DeepSeek。
//     其它错误照常传播；DeepSeek 再限流不无限重试（每个调用至多一次重试）。
//   - per-run 无正文审计（bellaUsage）：真实网关 host、实际执行模型（来自 CLI 结果
//     modelUsage）与次数、429/529 切换次数；由 runEngine 在 run 收尾时写回
//     mn_runs.metadata.bellaUsage。AsyncLocalStorage 每 run 隔离，无进程级可变 runId。
//   - GenerationResult.model 返回实际执行模型（modelUsage 键），与请求模型可区分。

import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LLMProvider } from './base';
import { GenerationParams, GenerationResult } from '../types/index.js';
import { normalizeAnthropicUsage } from './claude.js';
import { claudeCli429RetrySettings } from '../config/claudeCliRetry.js';
import {
  ARCHIVE_FALLBACK_MODEL,
  ARCHIVE_PRIMARY_MODEL,
  archiveLatchSwitched,
  archivePolicyApplies,
  currentRunArchive,
  detectGatewayStatus,
  latchMarkSwitched,
  noteFallbackSwitch,
  noteModelUsage,
} from '../lib/archiveBatch.js';

export interface ClaudeCliExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type ClaudeCliExec = (
  bin: string,
  args: string[],
  stdin: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
) => Promise<ClaudeCliExecResult | string>;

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
      // 非 0 退出也不再 reject：由 generate() 统一解析（429/529 识别需要 stderr）
      resolve({ code, stdout: out, stderr: err });
    });
    child.stdin.end(stdin);
  });

/**
 * 非零退出时附上 stderr 摘要（单行、≤300 字），否则排障只剩 "exit 1"。
 * 剔除 Claude Code 对网关模型名的固定提示（每次都有，不是错误原因）。
 */
export function stderrTail(stderr: string): string {
  const text = String(stderr ?? '')
    .split('\n')
    .filter((l) => l.trim() && !/doesn't recognize the model|unrecognized_model/.test(l))
    .join(' | ')
    .replace(/\s+/g, ' ')
    .trim();
  return text ? `: ${text.slice(0, 300)}` : '';
}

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
  /** 运行日志注入点：默认 noop（棘轮 G4.2：providers 不新增 console）；接线处传 console.warn */
  private log: (msg: string) => void;

  constructor(opts: { exec?: ClaudeCliExec; log?: (msg: string) => void } = {}) {
    super('claude-cli', 'oauth');
    this.exec = opts.exec ?? defaultExec;
    this.log = opts.log ?? (() => {});
  }

  /** 网关 429/529 退避参数（MN_CLI_429_RETRIES / MN_CLI_429_BACKOFF_MS，读集中在 config/claudeCliRetry.ts） */
  private retrySettings() {
    return claudeCli429RetrySettings();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private model(params?: GenerationParams): string {
    const m = params?.model?.trim();
    if (m && /^(claude|opus|sonnet|haiku)/i.test(m)) return m;
    return process.env.MN_STAGED_CLAUDE_MODEL?.trim() || 'sonnet';
  }

  /** 归档批次政策：latch 已切换 → 本批后续调用直接走 DeepSeek（不浪费一次 GLM 调用） */
  private modelForRun(requested: string): { model: string; preSwitched: boolean } {
    if (
      requested === ARCHIVE_PRIMARY_MODEL
      && archivePolicyApplies()
      && archiveLatchSwitched()
    ) {
      return { model: ARCHIVE_FALLBACK_MODEL, preSwitched: true };
    }
    return { model: requested, preSwitched: false };
  }

  /**
   * 解析 CLI 输出为最终结果对象。兼容两种 stdout 形状：
   * 单个 type=result 对象，或事件数组（取最后一个 type=result）。
   * 解析失败 / 无结果 → 返回 null（由调用方走错误面处理）。
   */
  private parseResult(stdout: string): any | null {
    let parsed: any;
    try { parsed = JSON.parse(stdout); } catch { return null; }
    const j: any = Array.isArray(parsed)
      ? [...parsed].reverse().find((e) => e && typeof e === 'object' && e.type === 'result')
      : parsed;
    if (!j || typeof j !== 'object') return null;
    return j;
  }

  /**
   * 结构化错误面：只用于 429/529 识别 —— 非零退出 stderr（CLI 控制面，永不携带会议正文）
   * + is_error 结果文本 + wrapper gw_status 标记。成功正文绝不进入这里。
   */
  private errorSurface(code: number | null, stderr: string, j: any | null): string {
    const parts: string[] = [];
    if (code !== 0 && code !== null) parts.push(stderr || '');
    if (j) {
      if (j.is_error) {
        // is_error 时 result 字段承载的是错误消息（控制面），不是会议正文
        parts.push(String(j.result ?? ''));
        if (j.subtype) parts.push(String(j.subtype));
      }
      if (typeof j.subtype === 'string' && j.subtype.startsWith('error_') && !j.is_error) {
        parts.push(j.subtype);
      }
    }
    return parts.join('\n');
  }

  /** 单次调用（不做降级判断），返回解析后的结果对象与原始退出信息 */
  private async callOnce(
    model: string,
    prompt: string,
    params: GenerationParams | undefined,
  ): Promise<{ res: ClaudeCliExecResult; j: any | null; pooled: boolean }> {
    const prefix = params?.cachePrefix;
    const usePrefix = !!prefix && prompt.startsWith(prefix);
    const system = [params?.systemPrompt ?? '', usePrefix ? prefix! : ''].filter(Boolean).join('\n\n');
    const stdin = usePrefix ? prompt.slice(prefix!.length) : prompt;

    if (usesMeetingExchange()) {
      const receipt = await runMeetingModel(model, system, stdin || ' ');
      if (!receipt.ok) {
        const stderr = receipt.reason === '429' || receipt.reason === '529' ? 'gw_status=' + receipt.reason : '';
        return { res: { code: 1, stdout: '', stderr }, j: null, pooled: true };
      }
      const { modelUsage } = receipt;
      return { res: { code: 0, stdout: '', stderr: '' }, pooled: true,
        j: { result: receipt.content, usage: receipt.usage, modelUsage } };
    }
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
      const wrapper = bellaClaudeWrapper();
      return await withBellaModelSlot(wrapper ? 'bella' : 'claude', model, async credential => {
        const env = oauthEnv();
        delete env.MN_BELLA_SLOT_TOKEN;
        const bin = credential && wrapper ? wrapper : (process.env.CLAUDE_CLI_BIN?.trim() || 'claude');
        if (credential && wrapper) env.MN_BELLA_SLOT_TOKEN = credential.token;
        let output: Awaited<ReturnType<ClaudeCliExec>>;
        try { output = await this.exec(bin, args, stdin || ' ', env, timeout); }
        catch (error) {
          if (!credential) throw error;
          throw Error('Claude Bella process failed or timed out');
        }
        const res = typeof output === 'string' ? { code: 0, stdout: output, stderr: '' } : output;
        return { res, j: this.parseResult(res.stdout), pooled: !!credential };
      }, ({ res, j }) => {
        const surf = this.errorSurface(res.code, res.stderr, j);
        return !!detectGatewayStatus(surf) || /"code"\s*:\s*"?1302\b/.test(surf)
          || (res.code === 0 && !j?.is_error && !j?.result?.trim?.());
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** 从结果对象取实际执行模型（CLI modelUsage 键），并计入 per-run 审计 */
  private recordExecutedModel(j: any | null, fallbackModel: string): string {
    const usage = j?.modelUsage;
    const models = usage && typeof usage === 'object' && !Array.isArray(usage)
      ? Object.keys(usage).filter((name) => usage[name] && typeof usage[name] === 'object')
      : [];
    const runId = currentRunArchive()?.runId;
    if (runId && archivePolicyApplies()) {
      for (const model of models) noteModelUsage(runId, model);
    }
    return models.length ? models.join('+') : fallbackModel;
  }

  /** 单次调用（不做降级判断），返回解析后的结果对象与原始退出信息 */
  private async attemptOnce(
    model: string,
    prompt: string,
    params: GenerationParams | undefined,
  ) {
    const { res, j, pooled } = await this.callOnce(model, prompt, params);
    const surf = this.errorSurface(res.code, res.stderr, j);
    const status = detectGatewayStatus(surf);
    const gateway = status ? ` (HTTP ${status})` : '';
    // 失败判定（结构化）：非零退出 / is_error / 空 result
    if (res.code !== 0) {
      return { ok: false as const, model, res, j, surf,
        error: new Error(`claude CLI exit ${res.code}${gateway}${pooled ? '' : stderrTail(res.stderr)}`) };
    }
    if (j && (j.is_error || (typeof j.subtype === 'string' && j.subtype.startsWith('error_')))) {
      const reason = gateway || (/rate[ _]limit/i.test(surf) ? ' (rate limited)' : '');
      return { ok: false as const, model, res, j, surf,
        error: new Error(`claude CLI 返回错误${reason}`) };
    }
    if (!j) {
      return { ok: false as const, model, res, j, surf: res.stderr || '',
        error: new Error(`claude CLI 缺少结果对象或输出不是合法 JSON`) };
    }
    const content = j.result;
    if (typeof content !== 'string' || !content.trim()) {
      return { ok: false as const, model, res, j, surf: this.errorSurface(0, '', j),
        error: new Error('claude CLI 结果正文为空或类型无效') };
    }
    return { ok: true as const, model, res, j, surf: '', error: null };
  }

  /**
   * 单模型调用 + 网关 429/529 指数退避重试：只在错误面识别到真实网关限流时重试
   * （detectGatewayStatus 锚定模式），其它错误立即返回/传播。重试次数与退避由
   * MN_CLI_429_RETRIES / MN_CLI_429_BACKOFF_MS 控制，默认 2 次、20s/60s，120s 封顶。
   */
  private async attemptWithBackoff(
    model: string,
    prompt: string,
    params: GenerationParams | undefined,
  ) {
    const { retries, backoffMs, capMs } = this.retrySettings();
    let out = await this.attemptOnce(model, prompt, params);
    let retried = 0;
    for (;;) {
      if (out.ok || retried >= retries) return out;
      const gw = detectGatewayStatus(out.surf);
      if (!gw) return out;
      retried++;
      const delayMs = Math.min(capMs, backoffMs * 3 ** (retried - 1));
      this.log(`[claude-cli] ${model} 网关 ${gw}，退避 ${delayMs}ms 后重试 ${retried}/${retries}`);
      await this.sleep(delayMs);
      out = await this.attemptOnce(model, prompt, params);
    }
  }

  async generate(prompt: string, params?: GenerationParams): Promise<GenerationResult> {
    const runId = currentRunArchive()?.runId;
    const requested = this.model(params);
    const { model: firstModel, preSwitched } = this.modelForRun(requested);
    const policyActive = archivePolicyApplies();

    const first = await this.attemptWithBackoff(firstModel, prompt, params);
    let out = first;
    let executedModel = firstModel;

    // ---- 网关真实 429/529 → 批次切换 + fallback（fallback 同样带退避重试）----
    // 只在错误面上识别（detectGatewayStatus 的锚定模式），成功正文绝不扫描；
    // latch 已切换的直连调用（preSwitched）再失败 → 退避耗尽后照常传播。
    if (!out.ok) {
      const gw = detectGatewayStatus(out.surf);
      if (gw && policyActive && firstModel === ARCHIVE_PRIMARY_MODEL && !preSwitched) {
        // 并发安全（单进程同步段）：先记 latch 再计数，多路并发只切一次
        latchMarkSwitched(gw);
        if (runId) noteFallbackSwitch(runId, gw);
        const retry = await this.attemptWithBackoff(ARCHIVE_FALLBACK_MODEL, prompt, params);
        if (retry.ok) {
          out = retry;
          executedModel = ARCHIVE_FALLBACK_MODEL;
        } else {
          // fallback 退避耗尽仍失败：传播，不无限重试
          throw retry.error;
        }
      } else {
        throw out.error;
      }
    } else {
      executedModel = out.model;
    }

    const j = out.j!;
    // 实际执行模型（来自 modelUsage 的真实模型名），让主控可区分请求模型 vs 实际执行模型
    const actualModel = this.recordExecutedModel(j, executedModel);
    return { content: j.result, model: actualModel, usage: normalizeAnthropicUsage(j.usage) };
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
