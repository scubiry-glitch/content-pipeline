// runs/modePolicy.ts — 未指定生成模式时的默认策略（2026-12-07 用户决定）
//
//   重要会议（手动勾选优先；否则自动识别）且转写 ≤ MN_CP_MAX_CHARS（默认 4 万字）→ 'claude-cli'（cp，深度）
//   其余 → 'staged'
//
// 自动识别是纯规则（不调 LLM）：标题关键词 / 会议类型（战略·路演）/ 正文强信号出现 ≥3 次。
// 超长会议即使重要也走 staged：cp 是单次调用，输出 4.5–7.3 万 token，长会容易撞超时。
// MN_AUTO_CP=0 关闭 cp 分支（全部 staged）。

import type { RunMode } from '../types.js';

export const CP_MAX_CHARS_DEFAULT = 40_000;

/** 标题命中即视为重要 */
const TITLE_KEYWORDS = [
  '战略', '董事会', '股东会', '决策会', '投决', '投资决策', '路演', '融资', '并购', '签约',
  '客户', '续约', '复盘', '年度', '季度规划', '预算', '定价', '高管', '总裁', 'CEO', '合伙人',
];

/** 正文强信号：出现总次数 ≥ BODY_MIN_HITS 才算重要 */
const BODY_SIGNALS = ['决定', '拍板', '签约', '投资方', '董事会', '战略', '定价', '预算', '并购', '融资', '续约'];
const BODY_MIN_HITS = 3;

const IMPORTANT_KINDS = new Set(['strategy_roadshow']);

export interface ImportanceInput {
  title: string;
  content: string;
  meetingKind?: string | null;
  /** 上传时手动勾选；undefined = 未勾选，交给自动识别 */
  manual?: boolean;
  /** 可选 workspaceId；若命中 MN_STAGED_PILOT_WORKSPACES 则优先启用 staged 试点（ADR-006 P1.9） */
  workspaceId?: string | null;
}

export interface ImportanceResult {
  important: boolean;
  source: 'manual' | 'auto';
  reason: string;
}

export function detectImportance(input: ImportanceInput): ImportanceResult {
  if (typeof input.manual === 'boolean') {
    return { important: input.manual, source: 'manual', reason: input.manual ? '手动标记为重要会议' : '手动标记为非重要' };
  }
  const title = input.title ?? '';
  const titleHit = TITLE_KEYWORDS.find((k) => title.toLowerCase().includes(k.toLowerCase()));
  if (titleHit) return { important: true, source: 'auto', reason: `标题含「${titleHit}」` };
  if (input.meetingKind && IMPORTANT_KINDS.has(input.meetingKind)) {
    return { important: true, source: 'auto', reason: `会议类型 ${input.meetingKind}` };
  }
  const body = input.content ?? '';
  let hits = 0;
  const matched: string[] = [];
  for (const k of BODY_SIGNALS) {
    const n = body.split(k).length - 1;
    if (n > 0) { hits += n; matched.push(k); }
  }
  if (hits >= BODY_MIN_HITS) return { important: true, source: 'auto', reason: `正文重要信号 ${hits} 次（${matched.join('、')}）` };
  return { important: false, source: 'auto', reason: '未命中重要会议规则' };
}

export interface ModeDecision {
  mode: Extract<RunMode, 'claude-cli' | 'staged'>;
  important: boolean;
  importanceSource: 'manual' | 'auto';
  /** 由策略自动决定（而非请求 / 来源显式指定） */
  auto: true;
  reason: string;
}

export function isStagedPilotWorkspace(
  workspaceId: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const ws = String(workspaceId ?? '').trim().toLowerCase();
  if (!ws) return false;
  const raw = String(env.MN_STAGED_PILOT_WORKSPACES ?? '').trim();
  if (!raw) return false;
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .includes(ws);
}

export function resolveAutoMode(input: ImportanceInput, env: NodeJS.ProcessEnv = process.env): ModeDecision {
  const imp = detectImportance(input);
  const base = { important: imp.important, importanceSource: imp.source, auto: true as const };
  if (isStagedPilotWorkspace(input.workspaceId, env)) {
    return { ...base, mode: 'staged', reason: `试点工作区 (${input.workspaceId}) 已启用 staged` };
  }
  if (!imp.important) return { ...base, mode: 'staged', reason: imp.reason };
  if (String(env.MN_AUTO_CP ?? '').trim() === '0') return { ...base, mode: 'staged', reason: `${imp.reason}；MN_AUTO_CP=0，cp 已关闭` };
  const maxRaw = Number(env.MN_CP_MAX_CHARS);
  const max = Number.isFinite(maxRaw) && maxRaw > 0 ? maxRaw : CP_MAX_CHARS_DEFAULT;
  const chars = (input.content ?? '').length;
  if (chars > max) return { ...base, mode: 'staged', reason: `${imp.reason}；转写 ${chars} 字超过 cp 上限 ${max}` };
  return { ...base, mode: 'claude-cli', reason: imp.reason };
}

export function parseImportantField(v: string | undefined | null): boolean | undefined {
  const s = String(v ?? '').trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(s)) return true;
  if (['false', '0', 'no', 'off'].includes(s)) return false;
  return undefined;
}

const EXPLICIT_MODES: readonly RunMode[] = ['multi-axis', 'claude-cli', 'api-oneshot', 'staged'];

export type UploadModeResult =
  | { ok: true; mode: RunMode; decision: ModeDecision | null }
  | { ok: false; error: string };

/**
 * 上传入口的模式决定：请求显式模式 > 来源 config.defaults.mode > 策略（resolveAutoMode）。
 * 请求 mode='auto' 强制走策略（忽略来源默认）。
 */
export function decideUploadMode(args: ImportanceInput & {
  requestedMode?: string | null;
  sourceDefaultMode?: string | null;
  important?: boolean;
}, env: NodeJS.ProcessEnv = process.env): UploadModeResult {
  const req = (args.requestedMode ?? '').trim();
  const policy = (): UploadModeResult => {
    const decision = resolveAutoMode({
      title: args.title,
      content: args.content,
      meetingKind: args.meetingKind,
      manual: args.important ?? args.manual,
      workspaceId: args.workspaceId ?? null,
    }, env);
    return { ok: true, mode: decision.mode, decision };
  };
  if (req === 'auto') return policy();
  if (req) {
    return (EXPLICIT_MODES as readonly string[]).includes(req)
      ? { ok: true, mode: req as RunMode, decision: null }
      : { ok: false, error: `invalid mode (allowed: auto/${EXPLICIT_MODES.join('/')})` };
  }
  const src = (args.sourceDefaultMode ?? '').trim();
  if (src && src !== 'auto' && (EXPLICIT_MODES as readonly string[]).includes(src)) return { ok: true, mode: src as RunMode, decision: null };
  return policy();
}
