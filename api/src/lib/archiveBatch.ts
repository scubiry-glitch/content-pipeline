// lib/archiveBatch.ts — 归档批次 429/529 网关降级 + per-run 无正文审计
//
// 背景（2026-12-08，archiveBatchId='20261208-laptop'）：
//   归档原路由 = 真实 Claude Code → Bella 网关 → glm-5.3-flash。
//   当网关返回真实 HTTP 429 / 529 时，把本批后续调用切到已验证可用的
//   Bella DeepSeek V4.1（model ID: deepseek-v4.1-flash，以真实 modelUsage 为准），
//   当前失败调用用同一输入重试一次。其它错误照常传播，DeepSeek 再限流不无限重试。
//
// 并发安全设计：
//   - per-run 上下文用 AsyncLocalStorage（每 run 隔离，无进程级可变 runId）；
//   - 批次 latch 是同步 read-modify-write（Node 单线程，无 await 插入 ⇒ 原子），
//     持久化在文件，跨调用/跨重启记住切换；
//   - 政策只对 archiveBatchId === MN_ARCHIVE_BATCH_ID 的 run 生效；
//     删除 latch 文件（或清空 MN_ARCHIVE_BATCH_ID）即可撤销，路由回到 GLM。
//   - 绝不把会议原文、密钥、header 或模型自由文本写进 latch / 审计 / 日志。

import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// per-run 上下文（AsyncLocalStorage）
// ---------------------------------------------------------------------------

export interface RunArchiveContext {
  runId: string;
  /** mn_runs.metadata.archiveBatchId（由 runEngine 在 claim 后读出） */
  archiveBatchId?: string | null;
}

const runArchiveStorage = new AsyncLocalStorage<RunArchiveContext>();

/** 包住一个 run 的整个执行树；所有 LLM 调用经 ALS 自动继承上下文 */
export function withRunArchive<T>(ctx: RunArchiveContext, fn: () => Promise<T>): Promise<T> {
  return runArchiveStorage.run(ctx, fn);
}

export function currentRunArchive(): RunArchiveContext | null {
  return runArchiveStorage.getStore() ?? null;
}

// ---------------------------------------------------------------------------
// 批次配置与 latch
// ---------------------------------------------------------------------------

/** 本次归档批次的降级模型（历史实测可用 ID，以真实 modelUsage 为准；ARCHIVE_FALLBACK_MODEL 可覆盖） */
export const ARCHIVE_FALLBACK_MODEL = process.env.ARCHIVE_FALLBACK_MODEL?.trim() || 'deepseek-v4.1-flash';
/** 主路由模型（项目主力 glm-5.3-flash；ARCHIVE_PRIMARY_MODEL 可覆盖，如 glm-5.4） */
export const ARCHIVE_PRIMARY_MODEL = process.env.ARCHIVE_PRIMARY_MODEL?.trim() || 'glm-5.3-flash';

/** 政策归属批次：worker 侧配置（api/.env），空 = 政策整体失效 */
export function configuredArchiveBatchId(): string {
  return String(process.env.MN_ARCHIVE_BATCH_ID ?? '').trim();
}

export interface ArchiveLatch {
  archiveBatchId: string;
  /** 网关真实 429 → 已切换 */
  switched429: boolean;
  /** 网关真实 529 → 已切换 */
  switched529: boolean;
  fallbackModel: string;
  updatedAt: string;
}

export function archiveLatchFile(): string {
  const p = String(process.env.MN_ARCHIVE_LATCH_FILE ?? '').trim();
  if (p) return p;
  return join(homedir(), 'worker', '.mn-archive-batch-latch.json');
}

function latchRead(): ArchiveLatch | null {
  try {
    if (!existsSync(archiveLatchFile())) return null;
    const l = JSON.parse(readFileSync(archiveLatchFile(), 'utf-8'));
    if (!l || typeof l.archiveBatchId !== 'string') return null;
    return l as ArchiveLatch;
  } catch {
    return null;
  }
}

function latchWrite(l: ArchiveLatch): void {
  // 临时文件 + 原子 rename，避免并发读者读到半截 JSON；不落任何正文
  const f = archiveLatchFile();
  const tmp = `${f}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(l, null, 2) + '\n');
  try {
    renameSync(tmp, f);
  } catch {
    // 极端情况（跨设备等）退化为直接写
    writeFileSync(f, JSON.stringify(l, null, 2) + '\n');
    try { unlinkSync(tmp); } catch { /* noop */ }
  }
}

/**
 * 当前 run 是否受归档降级政策管辖：
 * run.metadata.archiveBatchId 必须与 worker 配置的 MN_ARCHIVE_BATCH_ID 一致。
 */
export function archivePolicyApplies(ctx: RunArchiveContext | null = currentRunArchive()): boolean {
  const cfg = configuredArchiveBatchId();
  if (!cfg) return false;
  return !!ctx?.archiveBatchId && String(ctx.archiveBatchId) === cfg;
}

/**
 * 批次 latch 是否已经切换（本批后续调用直接走 DeepSeek，不再浪费一次 GLM 调用）。
 * 返回导致切换的状态码，未切换返回 null。
 */
export function archiveLatchSwitched(): '429' | '529' | null {
  const l = latchRead();
  if (!l || !archivePolicyApplies({ runId: '-', archiveBatchId: l.archiveBatchId })) return null;
  if (l.switched429) return '429';
  if (l.switched529) return '529';
  return null;
}

/**
 * 记录批次级切换（并发安全：单进程同步段内完成 read→modify→write）。
 * 只写布尔与时间戳，不写 runId/正文/模型自由文本之外的信息。
 */
export function latchMarkSwitched(code: '429' | '529'): void {
  const l = latchRead() ?? {
    archiveBatchId: configuredArchiveBatchId(),
    switched429: false,
    switched529: false,
    fallbackModel: ARCHIVE_FALLBACK_MODEL,
    updatedAt: '',
  };
  if (code === '429') l.switched429 = true;
  if (code === '529') l.switched529 = true;
  l.updatedAt = new Date().toISOString();
  latchWrite(l);
}

/** 供主控撤销批次：删除 latch 文件即回到 GLM 主路由 */
export function clearArchiveLatch(): boolean {
  try {
    const f = archiveLatchFile();
    if (existsSync(f)) {
      unlinkSync(f);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// per-run 无正文审计统计（bellaUsage）
// ---------------------------------------------------------------------------

export interface BellaUsage {
  /** 真实 Bella 网关 host（不含路径、不含凭证） */
  host: string;
  /** 实际成功调用的 modelUsage 模型名 → 次数 */
  models: Record<string, number>;
  /** 本 run 内 429 触发的切换次数（含重试一次；latch 已切换的直连调用不计） */
  fallback429: number;
  /** 本 run 内 529 触发的切换次数 */
  fallback529: number;
}

const bellaUsageByRun = new Map<string, BellaUsage>();

/** 真实 Bella host（来自 worker 进程 env 的网关 URL，只取 host，不含凭证） */
export function bellaGatewayHost(): string {
  try {
    const raw = String(process.env.ANTHROPIC_BASE_URL ?? '').trim();
    if (!raw) return 'unknown';
    return new URL(raw).host;
  } catch {
    return 'unknown';
  }
}

function usageFor(runId: string): BellaUsage {
  let u = bellaUsageByRun.get(runId);
  if (!u) {
    u = { host: bellaGatewayHost(), models: {}, fallback429: 0, fallback529: 0 };
    bellaUsageByRun.set(runId, u);
  }
  return u;
}

/** run 开始时清一次（resume/重跑不串上一轮计数） */
export function resetBellaUsage(runId: string): void {
  bellaUsageByRun.delete(runId);
}

/** 记一次实际执行模型（优先来自 CLI 结果 modelUsage 的真实模型名） */
export function noteModelUsage(runId: string, model: string, n = 1): void {
  if (!runId || !model) return;
  const u = usageFor(runId);
  u.models[model] = (u.models[model] ?? 0) + n;
}

/** 记一次 429/529 触发的切换（当前失败调用 → DeepSeek 重试一次） */
export function noteFallbackSwitch(runId: string, code: '429' | '529'): void {
  if (!runId) return;
  const u = usageFor(runId);
  if (code === '429') u.fallback429 += 1;
  if (code === '529') u.fallback529 += 1;
}

/** run 结束时取走（取后即清）并写回 mn_runs.metadata.bellaUsage；无调用返回 null */
export function takeBellaUsage(runId: string): BellaUsage | null {
  const u = bellaUsageByRun.get(runId) ?? null;
  bellaUsageByRun.delete(runId);
  return u;
}

// ---------------------------------------------------------------------------
// 结构化 429/529 识别（只在错误控制面文本上匹配，成功正文绝不扫描）
// ---------------------------------------------------------------------------

/**
 * 从"错误面"（CLI 非零退出的 stderr / is_error 结果文本 / 错误事件结构化字段 /
 * wrapper 的 gw_status 标记）识别真实网关 HTTP 429 / 529。
 * 刻意用锚定模式（API Error / HTTP status / "status":NNN / gw_status=NNN），
 * 避免成功会议正文里出现 429、529 数字导致误切。
 */
export function detectGatewayStatus(errSurface: string): '429' | '529' | null {
  if (!errSurface) return null;
  const m =
    errSurface.match(/\bgw_status=(429|529)\b/) ||
    errSurface.match(/\bAPI Error\b[^\n]{0,120}?\b(429|529)\b/) ||
    errSurface.match(/\bHTTP status\b[^\n]{0,40}?\b(429|529)\b/) ||
    errSurface.match(/\bHTTP\s+(429|529)\b/) ||
    errSurface.match(/"status"\s*:\s*(429|529)\b/) ||
    errSurface.match(/\boverloaded_error\b[^\n]{0,120}?\b(529)\b/) ||
    // pi CLI：网关错误码裸露在 stderr/stdout 行首（如 `429 {"error":...}`）
    errSurface.match(/^\s*(429|529)\s*(\{|$)/m);
  if (!m) return null;
  return m[1] === '529' ? '529' : '429';
}
