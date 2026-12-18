// runs/staged/stage2.ts — Stage 2 跨会议对齐判定（ADR-005 §6 Stage 2「判定 / 写入」/ G2.2）
//
// 输入：本场已落库的骨架节点（localId → UUID）+ G2.1 召回的候选（H01…）
// 判定：LLM 1 次（解析失败 / 报错重试 1 次），输出 ADR §4.4 的 L2 关系，每条必须引用本场 turn
// 写入：代码把 H 标签 / localId 映射回 UUID，按关系风险等级与置信度门槛写成 active 或 proposed，
//       走 replaceRelationsForSource(layer=L2, 来源 stage2)。**只写边，不写任何节点状态**——
//       状态 / 计数由 L3 刷新器按边派生（G3.1）。

import type { MeetingNotesDeps } from '../../types.js';
import { safeJsonParse } from '../../axes/_shared.js';
import { normalizeNodeText } from '../nodeIdentity.js';
import {
  RELATION_CATALOG,
  replaceRelationsForSource,
  type RelationInput,
  type RelationStatus,
  type ReplaceResult,
} from '../../relations/relationStore.js';
import { renderTurn, type Stage0Result } from './stage0.js';
import { exchangeTarget } from '../../../../config/meetingExchange.js';
import { withMeetingSources } from './meetingExchange.js';
import { captureLogic, type LogicSnapshot } from './stageLogic.js';
import { quoteMatches } from './stage4.js';
import type { ResolveResult } from './stage15.js';
import type { RecallResult, SelectedCandidate } from './stage2Recall.js';
import { ALIGN_PROMPT_VERSION, L2_RULES, buildAlignSystemPrompt } from './prompts/align.js';

export { ALIGN_PROMPT_VERSION, buildAlignSystemPrompt };

export const MEETING_NODE_TYPE = 'mn.meeting';

// ---------- 门槛 ----------

export interface AlignThresholds {
  /** 高风险关系（completes / cancels / supersedes / confirms / falsifies）生效门槛 */
  high: number;
  /** 中风险关系（resolves / validates / invalidates / same_as）生效门槛 */
  mid: number;
}

export const DEFAULT_ALIGN_THRESHOLDS: AlignThresholds = { high: 0.8, mid: 0.6 };

function envThreshold(v: string | undefined, fallback: number): number {
  if (v == null || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : fallback;
}

export function alignThresholdsFromEnv(env: Record<string, string | undefined> = process.env): AlignThresholds {
  return {
    high: envThreshold(env.MN_STAGED_L2_HIGH_THRESHOLD, DEFAULT_ALIGN_THRESHOLDS.high),
    mid: envThreshold(env.MN_STAGED_L2_MID_THRESHOLD, DEFAULT_ALIGN_THRESHOLDS.mid),
  };
}

export function statusFor(rel: string, confidence: number, th: AlignThresholds): RelationStatus {
  const risk = RELATION_CATALOG[rel]?.risk ?? 'low';
  if (risk === 'high') return confidence >= th.high ? 'active' : 'proposed';
  if (risk === 'mid') return confidence >= th.mid ? 'active' : 'proposed';
  return 'active';
}

// ---------- 上下文 ----------

export interface AlignContext {
  meetingId: string;
  stage0: Pick<Stage0Result, 'turns' | 'speakers'>;
  resolved: Pick<ResolveResult, 'skeleton'>;
  /** Stage 1.5 落库后的 localId → 节点 */
  persistedIds: Record<string, { type: string; id: string }>;
  candidates: SelectedCandidate[];
}

const TYPE_KIND: Record<string, string> = {
  'mn.decision': 'decision',
  'mn.commitment': 'commitment',
  'mn.assumption': 'assumption',
  'mn.question': 'question',
  'mn.risk': 'risk',
};

const KIND_LABEL: Record<string, string> = {
  decision: '决策', commitment: '承诺', assumption: '假设', question: '问题',
  judgment: '判断', counterfactual: '反事实', risk: '风险',
};

interface LocalNode { localId: string; kind: string; text: string; anchorTurns: number[] }

function localNodes(ctx: AlignContext): LocalNode[] {
  const sk: any = ctx.resolved.skeleton;
  const out: LocalNode[] = [];
  const push = (arr: any[] | undefined, textKey: string) => {
    for (const n of arr ?? []) {
      const p = ctx.persistedIds[n.localId];
      const kind = p ? TYPE_KIND[p.type] : undefined;
      if (!kind || kind === 'risk') continue;
      out.push({ localId: n.localId, kind, text: String(n[textKey] ?? ''), anchorTurns: n.anchorTurns ?? [] });
    }
  };
  push(sk.decisions, 'title');
  push(sk.commitments, 'text');
  push(sk.assumptions, 'text');
  push(sk.openQuestions, 'text');
  return out;
}

function bigramSet(s: string): Set<string> {
  const chars = Array.from(normalizeNodeText(s));
  const out = new Set<string>();
  for (let i = 0; i < chars.length - 1; i++) out.add(chars[i] + chars[i + 1]);
  return out;
}

/** 候选文本的 bigram 有多大比例出现在 turn 里（长 turn 对短候选更友好） */
function containment(candidate: Set<string>, turn: Set<string>): number {
  if (candidate.size < 3) return 0;
  let hit = 0;
  for (const g of candidate) if (turn.has(g)) hit += 1;
  return hit / candidate.size;
}

const EVIDENCE_CONTAINMENT = 0.5;
export const DEFAULT_EVIDENCE_BUDGET = 15_000;

/**
 * 选出放进 prompt 的本场 turn：先放本场节点的 anchor turn，再放与候选文本高度重合的 turn；
 * 按字数预算截断（至少保留 1 条），最后按 turn 序号升序。
 */
export function selectEvidenceTurns(ctx: AlignContext, budgetChars = DEFAULT_EVIDENCE_BUDGET): number[] {
  const turns = ctx.stage0.turns;
  const max = turns.length;
  const ordered: number[] = [];
  const seen = new Set<number>();
  const add = (n: number) => {
    if (Number.isInteger(n) && n >= 1 && n <= max && !seen.has(n)) {
      seen.add(n);
      ordered.push(n);
    }
  };
  // Reserve a direct witness per candidate before long lists of unrelated local anchors.
  for (const c of ctx.candidates) if (c.evidenceTurns?.length) add(c.evidenceTurns[0]);
  for (const n of localNodes(ctx)) n.anchorTurns.forEach(add);
  for (const c of ctx.candidates) c.evidenceTurns?.slice(1).forEach(add);

  const cands = ctx.candidates.map((c) => bigramSet(c.text));
  const scored: Array<{ n: number; s: number }> = [];
  for (const t of turns) {
    if (seen.has(t.n)) continue;
    const tb = bigramSet(t.text);
    let best = 0;
    for (const cb of cands) best = Math.max(best, containment(cb, tb));
    if (best >= EVIDENCE_CONTAINMENT) scored.push({ n: t.n, s: best });
  }
  scored.sort((a, b) => b.s - a.s || a.n - b.n).forEach((x) => add(x.n));

  const picked: number[] = [];
  let used = 0;
  for (const n of ordered) {
    const len = renderTurn(turns[n - 1]).length + 1;
    if (picked.length > 0 && used + len > budgetChars) continue;
    picked.push(n);
    used += len;
  }
  return picked.sort((a, b) => a - b);
}

function extraLine(c: SelectedCandidate): string {
  const e = c.extra ?? {};
  const bits: string[] = [];
  for (const [k, v] of Object.entries(e)) {
    if (v == null || v === '') continue;
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    bits.push(`${k}=${s.length > 80 ? s.slice(0, 80) + '…' : s}`);
  }
  return bits.length ? `（${bits.join('，')}）` : '';
}

export function buildAlignUserPrompt(ctx: AlignContext, opts: { title?: string; budgetChars?: number } = {}): string {
  const nodes = localNodes(ctx);
  const nodeLines = nodes.map((n) => `${n.localId} [${KIND_LABEL[n.kind] ?? n.kind}] ${n.text}（#t${n.anchorTurns.join(',#t')}）`);
  const candLines = ctx.candidates.map(
    (c) => `${c.label} [${KIND_LABEL[c.kind] ?? c.kind}] ${c.meetingDate ? c.meetingDate.slice(0, 10) : '?'} ${c.text}${extraLine(c)}`,
  );
  const speakerLines = ctx.stage0.speakers.map((s) => `${s.key} = ${s.label}`);
  const turns = selectEvidenceTurns(ctx, opts.budgetChars).map((n) => renderTurn(ctx.stage0.turns[n - 1]));
  return [
    `会议标题：${opts.title || '（无标题）'}`,
    '',
    '## 本场节点（src 用 localId；M = 本场会议）',
    nodeLines.length ? nodeLines.join('\n') : '（无）',
    '',
    '## 历史候选（dst 用 H 标签；日期为所属会议日期）',
    candLines.join('\n'),
    '',
    '## 说话人',
    speakerLines.length ? speakerLines.join('\n') : '（未标注）',
    '',
    '## 本场相关发言（节选）',
    turns.join('\n'),
  ].join('\n');
}

// ---------- 解析 ----------

export interface AlignEdge extends RelationInput {
  label: string;
  confidence: number;
}

export interface ParseAlignmentResult {
  logic?: LogicSnapshot[];
  ok: boolean;
  edges: AlignEdge[];
  issues: string[];
}

function toAnchors(v: unknown, max: number): { kept: number[]; bad: boolean } {
  if (!Array.isArray(v)) return { kept: [], bad: true };
  const kept = new Set<number>();
  let bad = false;
  for (const x of v) {
    const n = typeof x === 'number' ? x : Number(String(x).replace(/^#?t/i, ''));
    if (Number.isInteger(n) && n >= 1 && n <= max) kept.add(n);
    else bad = true;
  }
  return { kept: [...kept].sort((a, b) => a - b), bad };
}

function normAttrs(rel: string, a: unknown): Record<string, unknown> {
  if (!a || typeof a !== 'object') return {};
  const src = a as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const progress = src.progress;
  if (progress != null && progress !== '') {
    let p = Number(progress);
    if (Number.isFinite(p)) {
      if (p > 1 && p <= 100) p = p / 100;
      if (p >= 0 && p <= 1) out.progress = Math.round(p * 100) / 100;
    }
  }
  const due = src.newDue ?? src.new_due;
  if (typeof due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(due) && Number.isFinite(new Date(due).getTime())) {
    out.new_due = due;
  }
  const reason = src.reason;
  if (typeof reason === 'string' && reason.trim()) out.reason = reason.trim().slice(0, 300);
  const grade = String(src.evidenceGrade ?? src.evidence_grade ?? '').trim().toUpperCase();
  if (/^[ABCD]$/.test(grade)) out.evidence_grade = grade;
  void rel;
  return out;
}

export function parseAlignment(
  raw: string,
  ctx: AlignContext & { workspaceId?: string; meetingDate?: string | null; runId?: string | null },
  thresholds: AlignThresholds = DEFAULT_ALIGN_THRESHOLDS,
): ParseAlignmentResult {
  const parsed = safeJsonParse<any>(raw, null as any);
  const list = parsed && typeof parsed === 'object' && Array.isArray(parsed.relations) ? parsed.relations : null;
  if (!list) return { ok: false, edges: [], issues: ['输出不可解析或缺少 relations 数组'] };

  const byLabel = new Map(ctx.candidates.map((c) => [c.label, c]));
  const nodes = new Map(localNodes(ctx).map((n) => [n.localId, n]));
  const maxTurn = ctx.stage0.turns.length;
  const issues: string[] = [];
  const edges: AlignEdge[] = [];
  const seen = new Set<string>();

  list.forEach((it: any, i: number) => {
    const tag = `#${i + 1}`;
    const rel = String(it?.rel ?? '').trim();
    const rule = L2_RULES[rel];
    if (!Object.hasOwn(L2_RULES, rel) || !rule) return void issues.push(`${tag}: 非 L2 关系 '${rel}'`);

    const dstLabel = String(it?.dst ?? '').trim().toUpperCase();
    const cand = byLabel.get(dstLabel);
    if (!cand) return void issues.push(`${tag}: 未知候选 '${it?.dst}'`);

    const srcRaw = String(it?.src ?? '').trim();
    let srcType: string;
    let srcId: string;
    let srcKind: string;
    if (srcRaw.toUpperCase() === 'M') {
      srcType = MEETING_NODE_TYPE;
      srcId = ctx.meetingId;
      srcKind = 'meeting';
    } else {
      const node = nodes.get(srcRaw);
      const p = ctx.persistedIds[srcRaw];
      if (!node || !p) return void issues.push(`${tag}: src '${srcRaw}' 不是本场已落库节点`);
      srcType = p.type;
      srcId = p.id;
      srcKind = node.kind;
    }
    if (!rule.src.includes(srcKind)) return void issues.push(`${tag}: ${rel} 的 src 不能是 ${srcKind}`);
    const dstOk = rule.dst[0] === 'same' ? cand.kind === srcKind : rule.dst.includes(cand.kind);
    if (!dstOk) return void issues.push(`${tag}: ${rel} 的 dst 不能是 ${cand.kind}`);

    const anchors = toAnchors(it?.anchorTurns, maxTurn);
    if (anchors.kept.length === 0) return void issues.push(`${tag}: 缺少有效的本场 anchorTurns`);

    let quote: string | null = typeof it?.quote === 'string' && it.quote.trim() ? it.quote.trim() : null;
    if (quote) {
      const texts = anchors.kept.map((n) => ctx.stage0.turns[n - 1]?.text ?? '');
      if (!quoteMatches(quote, texts)) {
        issues.push(`${tag}: quote 与 anchor 原文不符，已置空`);
        quote = null;
      }
    }

    let confidence = Number(it?.confidence);
    if (!Number.isFinite(confidence)) confidence = 0.5;
    confidence = Math.min(1, Math.max(0, confidence));

    const key = [srcType, srcId, cand.nodeType, cand.id, rel].join('|');
    if (seen.has(key)) return;
    seen.add(key);

    const witness = cand.evidenceWindows?.find(({ n, offset }) =>
      anchors.kept.includes(n) && !!quote && quoteMatches(quote, [
        ctx.stage0.turns[n - 1]?.text.slice(Math.max(0, offset - 24), offset + 120) ?? '',
      ]));
    const missedEvidence = cand.evidenceWindows?.length && !witness;
    if (witness) anchors.kept.sort((a, b) => Number(b === witness.n) - Number(a === witness.n));
    edges.push({
      label: cand.label,
      workspaceId: ctx.workspaceId ?? '',
      srcType,
      srcId,
      dstType: cand.nodeType,
      dstId: cand.id,
      rel,
      layer: 'L2',
      meetingId: ctx.meetingId,
      meetingDate: ctx.meetingDate ?? null,
      evidence: anchors.kept.map((turn, k) => ({ turn, ...(k === 0 && quote ? { quote } : {}) })),
      attrs: normAttrs(rel, it?.attrs),
      confidence,
      createdBy: 'llm',
      status: cand.kind === 'commitment' && (!quote || missedEvidence || cand.ambiguous || (cand.projectConflict && cand.previousAction !== rel) ||
        (['done','cancelled','canceled'].includes(String(cand.extra.state)) && cand.previousAction !== rel))
        ? 'proposed' : statusFor(rel, confidence, thresholds),
      runId: ctx.runId ?? null,
      promptVersion: ALIGN_PROMPT_VERSION,
    });
  });

  // 同一场互斥的终态没有先后依据，不能依赖插入顺序。
  for (const e of edges) {
    if (e.dstType !== 'mn.commitment' || !['completes','cancels'].includes(e.rel)) continue;
    // Reusing one generic quote across deliveries cannot settle multiple accounts.
    const witness = e.evidence?.[0];
    if (witness?.quote && edges.some(other => other.dstType === e.dstType && other.dstId !== e.dstId &&
      other.evidence?.[0]?.turn === witness.turn && other.evidence?.[0]?.quote === witness.quote))
      e.status = 'proposed';
    if (edges.some(other => other.dstId === e.dstId && other.rel === (e.rel === 'completes' ? 'cancels' : 'completes')))
      e.status = 'proposed';
  }

  // A reference cannot support a new business relationship. A replacement is not an open conflict.
  const claims = Array.isArray(parsed.logic) ? parsed.logic.filter((item: any) => !edges.some(e =>
    e.label === item?.dst && (e.rel === 'reuses' ||
      (item?.kind === 'conflicts_with' && ['supersedes', 'reaffirms', 'same_as'].includes(e.rel)
        && ctx.persistedIds[item?.src]?.id === e.srcId)))) : [];
  const logic = captureLogic({
    workspace: ctx.workspaceId ?? '', meeting: ctx.meetingId, day: ctx.meetingDate?.slice(0, 10) ?? '',
    turns: ctx.stage0.turns.map(t => t.text),
    current: localNodes(ctx).map(n => {
      const p = ctx.persistedIds[n.localId];
      return { label: n.localId, key: p.type + ':' + p.id, text: n.text, turns: n.anchorTurns };
    }),
    history: ctx.candidates.map(c => ({
      label: c.label, key: c.nodeType + ':' + c.id, text: c.text, meeting: c.meetingId,
      workspace: c.workspaceId ?? '', day: c.meetingDate?.slice(0, 10) ?? '',
    })),
  }, claims);
  return { ok: true, edges, issues, logic };
}

// ---------- 运行 ----------

export interface Stage2Result {
  logic?: LogicSnapshot[];
  promptVersion: string;
  skipped: string | null;
  edges: AlignEdge[];
  issues: string[];
  errors: string[];
  written: ReplaceResult | null;
  stats: {
    candidates: number;
    calls: number;
    edges: number;
    active: number;
    proposed: number;
    byRel: Record<string, number>;
    droppedItems: number;
    durationMs: number;
  };
}

export async function runStage2(
  deps: Pick<MeetingNotesDeps, 'db' | 'llm'>,
  args: Omit<AlignContext, 'candidates'> & {
    candidates?: SelectedCandidate[];
    recall: RecallResult;
    runId: string | null;
    title?: string;
    thresholds?: AlignThresholds;
    maxTokens?: number;
  },
): Promise<Stage2Result> {
  const t0 = Date.now();
  const thresholds = args.thresholds ?? alignThresholdsFromEnv();
  const candidates = args.recall.candidates;
  const ctx = {
    meetingId: args.meetingId,
    stage0: args.stage0,
    resolved: args.resolved,
    persistedIds: args.persistedIds,
    candidates,
    workspaceId: args.recall.anchor.workspaceId,
    meetingDate: args.recall.anchor.meetingDate || null,
    runId: args.runId,
  };
  const result: Stage2Result = {
    promptVersion: ALIGN_PROMPT_VERSION,
    skipped: args.recall.skipped,
    edges: [],
    issues: [],
    errors: [],
    written: null,
    stats: { candidates: candidates.length, calls: 0, edges: 0, active: 0, proposed: 0, byRel: {}, droppedItems: 0, durationMs: 0 },
  };
  const done = () => {
    result.stats.durationMs = Date.now() - t0;
    return result;
  };
  if (exchangeTarget() === 'volcano-beijing') {
    result.skipped = 'explicit-meeting-only';
    return done();
  }
  if (args.recall.skipped) return done();

  let edges: AlignEdge[] = [];
  if (candidates.length > 0) {
    const system = buildAlignSystemPrompt();
    const user = buildAlignUserPrompt(ctx, { title: args.title });
    let ok = false;
    let lastErr = '';
    for (const temperature of [0.1, 0.3]) {
      result.stats.calls += 1;
      try {
        const raw = await withMeetingSources([args.meetingId, ...candidates.map(c => c.meetingId)], () =>
          deps.llm.completeWithSystem(system, user, {
            temperature,
            maxTokens: args.maxTokens ?? 4000,
            responseFormat: 'json',
          }));
        const parsed = parseAlignment(raw, ctx, thresholds);
        if (parsed.ok) {
          edges = parsed.edges;
          result.issues = parsed.issues;
          result.logic = parsed.logic;
          ok = true;
          break;
        }
        lastErr = parsed.issues.join('; ');
      } catch (e) {
        lastErr = `LLM 调用失败 ${(e as Error).message}`;
      }
    }
    if (!ok) {
      result.errors.push(lastErr);
      return done();
    }
  }

  // 候选为空时也执行替换：本场旧的 stage2 边（如召回条件变化后不再成立的）会被撤回
  result.written = await replaceRelationsForSource(deps.db, {
    meetingId: args.meetingId,
    layer: 'L2',
    promptVersion: ALIGN_PROMPT_VERSION,
    runId: args.runId,
    relations: edges,
  });
  result.edges = edges;
  result.stats.edges = edges.length;
  result.stats.active = edges.filter((e) => e.status === 'active').length;
  result.stats.proposed = edges.filter((e) => e.status === 'proposed').length;
  for (const e of edges) result.stats.byRel[e.rel] = (result.stats.byRel[e.rel] ?? 0) + 1;
  result.stats.droppedItems = result.issues.filter((x) => !/quote/.test(x)).length;
  return done();
}
