// runs/staged/evalReport.ts — staged vs oneshot A/B 评估的纯函数部分（ADR-005 G1.6）
//
// 脚本 api/src/scripts/eval-staged-vs-oneshot.ts 负责 IO（读库、真实 LLM 调用、写报告），
// 这里只放可单测的计算与渲染。

import { quoteMatches } from './stage4.js';

export interface HitRate { checked: number; matched: number; rate: number | null }

export interface StagedEval {
  ok: boolean;
  error: string | null;
  segments: number;
  coveragePct: number;
  failedSegments: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /** 命中前缀缓存的输入 token（含在 inputTokens 内；provider 不报告时为 0） */
  cacheReadTokens?: number;
  ms: number;
  nodes: number;
  relations: number;
  /** Stage 4 报告：引文按 anchor turn 校验后的最终命中率 */
  quoteHitRateAnchored: number | null;
  /** Stage 1 原始输出的引文按全文逐字匹配（与 oneshot 同口径） */
  quoteHitRateTranscript: HitRate;
  relationFillRate: number | null;
  dropped: { nodes: number; fields: number; relations: number };
  retryCalls: number;
  /** G4.5：完整流水线（Stage 2 / 3 / 5）的结果；G1.6 只跑骨架时为空 */
  full?: FullPipelineEval;
}

export interface CallBreakdown { stage1: number; stage4: number; stage2: number; stage3: number; stage5: number; total: number }

export interface FullPipelineEval {
  callsByStage: CallBreakdown;
  /** L2 填充率 = 本场 staged 节点中至少挂 1 条 Stage 2 边（active / proposed）的占比 */
  l2: { candidates: number; edges: number; proposed: number; fillRate: number | null; skipped: string | null; error: string | null };
  /** Stage 3 填充率 = 本场 staged 决策中至少挂 1 条 Stage 3 边的占比 */
  stage3: { groups: number; failedGroups: number; relations: number; fillRate: number | null; error: string | null };
  stage5: { analysis: string | null; narrative: string | boolean | null; error: string | null };
}

export interface OneshotEval {
  runId: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  ms: number;
  nodes: number;
  relations: number;
  quoteHitRateTranscript: HitRate | null;
  loss: { outputTruncated: boolean; condensed: boolean; droppedPct: number };
}

export interface EvalRow {
  meetingId: string;
  title: string;
  chars: number;
  staged: StagedEval;
  oneshot: OneshotEval | null;
}

/** 从 oneshot 原始输出文本（可能被截断，不一定是合法 JSON）里取出所有完整的 "quote": "…" */
export function extractRawQuotes(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return [];
  const out: string[] = [];
  const re = /"quote"\s*:\s*("(?:[^"\\]|\\.)*")/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    try {
      const s = JSON.parse(m[1]);
      if (typeof s === 'string' && s.trim()) out.push(s.trim());
    } catch {
      /* 非法转义，跳过 */
    }
  }
  return out;
}

/** 引文按全文逐字匹配（忽略空白 / 标点 / 全半角） */
export function transcriptQuoteHitRate(quotes: string[], content: string): HitRate {
  const qs = quotes.filter((q) => typeof q === 'string' && q.trim());
  const matched = qs.filter((q) => quoteMatches(q, [content])).length;
  return { checked: qs.length, matched, rate: qs.length > 0 ? Math.round((matched / qs.length) * 1000) / 1000 : null };
}

/**
 * oneshot 的截断 / 丢失：输出 token 触顶（或 oneshotRawTruncated）= 截断；
 * 转写超过 MN_ONESHOT_TRANSCRIPT_MAX_CHARS = 被 condenseTranscriptForOneshot 压缩（每 chunk 只留头 900 + 尾 380 字）。
 */
export function oneshotLoss(args: {
  contentChars: number;
  outputTokens: number;
  rawTruncated: boolean | null;
  maxTokens: number;
  content?: string;
  maxChars?: number;
  chunkChars?: number;
}): { outputTruncated: boolean; condensed: boolean; droppedPct: number } {
  const maxChars = args.maxChars ?? 120_000;
  const chunkChars = args.chunkChars ?? 12_000;
  const outputTruncated = args.rawTruncated === true || (args.maxTokens > 0 && args.outputTokens >= args.maxTokens);
  const condensed = args.contentChars > maxChars;
  let droppedPct = 0;
  if (condensed) {
    const chunks = Math.ceil(args.contentChars / chunkChars);
    const kept = Math.min(args.contentChars, chunks * (900 + 380));
    droppedPct = Math.round((1 - kept / args.contentChars) * 100);
  }
  return { outputTruncated, condensed, droppedPct };
}

/** Stage 0 分段对 turn 的覆盖率（%） */
export function stagedCoverage(turnCount: number, segments: Array<{ fromTurn: number; toTurn: number }>): number {
  if (turnCount <= 0) return 100;
  const covered = new Set<number>();
  for (const s of segments) for (let n = s.fromTurn; n <= s.toTurn; n++) if (n >= 1 && n <= turnCount) covered.add(n);
  return Math.round((covered.size / turnCount) * 1000) / 10;
}

/** 节点中至少有一条边的占比；没有节点时为 null */
export function fillRate(nodeIds: string[], endpoints: Set<string>): number | null {
  const ids = [...new Set(nodeIds)];
  if (ids.length === 0) return null;
  return ids.filter((id) => endpoints.has(id)).length / ids.length;
}

/** 按 stage 汇总 LLM 调用次数（各 stage 的 stats 里已有 calls） */
export function stagedCallBreakdown(s: {
  stage1: { calls?: number } | null;
  stage4: { retryCalls?: number } | null;
  stage2: { calls?: number } | null;
  stage3: { calls?: number } | null;
  stage5: { llmCalls?: number } | null;
}): CallBreakdown {
  const b = {
    stage1: s.stage1?.calls ?? 0,
    stage4: s.stage4?.retryCalls ?? 0,
    stage2: s.stage2?.calls ?? 0,
    stage3: s.stage3?.calls ?? 0,
    stage5: s.stage5?.llmCalls ?? 0,
  };
  return { ...b, total: b.stage1 + b.stage4 + b.stage2 + b.stage3 + b.stage5 };
}

// ---------- 渲染 ----------

const pct = (x: number | null | undefined) => (x == null ? '—' : `${(Math.round(x * 1000) / 10).toFixed(1)}%`);
const hit = (h: HitRate | null | undefined) => (!h || h.rate == null ? '—' : `${pct(h.rate)}（${h.matched}/${h.checked}）`);
const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const sec = (ms: number) => `${Math.round(ms / 1000)}s`;

function sum(rows: EvalRow[], f: (r: EvalRow) => number): number {
  return rows.reduce((s, r) => s + (f(r) || 0), 0);
}

function pooled(hs: Array<HitRate | null | undefined>): HitRate {
  const checked = hs.reduce((s, h) => s + (h?.checked ?? 0), 0);
  const matched = hs.reduce((s, h) => s + (h?.matched ?? 0), 0);
  return { checked, matched, rate: checked > 0 ? matched / checked : null };
}

export function renderEvalReport(rows: EvalRow[], meta: { date: string; model: string; notes?: string[]; full?: boolean }): string {
  const L: string[] = [];
  if (meta.full) {
    L.push(`# staged（Stage 0–5）vs oneshot 最终评估（${meta.date}）`, '');
    L.push(`> ADR-005 G4.5 · 脚本 \`api/src/scripts/eval-staged-vs-oneshot.ts --full\` 生成。staged 跑完整流水线 Stage 0 → 1 → 4 → 1.5 → (2 ∥ 3) → 5，`);
  } else {
    L.push(`# staged vs oneshot A/B 评估（${meta.date}）`, '');
    L.push(`> ADR-005 G1.6 · 脚本 \`api/src/scripts/eval-staged-vs-oneshot.ts\` 生成。staged 只跑 Stage 0 → 1 → 4 → 1.5（无 Stage 2/3/5），`);
  }
  L.push(`> oneshot 数据**直接读库里已有的最近一次成功运行**，没有重跑。staged 模型：\`${meta.model}\`。`, '');

  L.push('## 每场明细', '');
  L.push('| 会议 | 字数 | 模式 | 调用 | 输入/输出 token | 耗时 | 节点 | 关系 | 引文命中（全文） | 截断 / 丢失 |');
  L.push('|---|---:|---|---:|---:|---:|---:|---:|---:|---|');
  for (const r of rows) {
    const s = r.staged;
    const name = `${r.title.slice(0, 24)}<br>\`${r.meetingId.slice(0, 8)}\``;
    if (!s.ok) {
      L.push(`| ${name} | ${r.chars} | staged | — | — | — | — | — | — | ❌ ${s.error ?? '失败'} |`);
    } else {
      const lossS = `分段 ${s.segments}，覆盖 ${s.coveragePct}%${s.failedSegments ? `，失败段 ${s.failedSegments}` : ''}`;
      L.push(`| ${name} | ${r.chars} | staged | ${s.calls} | ${k(s.inputTokens)} / ${k(s.outputTokens)} | ${sec(s.ms)} | ${s.nodes} | ${s.relations} | ${hit(s.quoteHitRateTranscript)} | ${lossS} |`);
    }
    const o = r.oneshot;
    if (!o) {
      L.push(`| | | oneshot | — | — | — | — | — | — | 库里没有成功的 oneshot 运行 |`);
    } else {
      const loss = [
        o.loss.outputTruncated ? '输出截断（token 触顶）' : '未截断',
        o.loss.condensed ? `转写被压缩，约丢 ${o.loss.droppedPct}%` : '转写完整',
      ].join('；');
      L.push(`| | | oneshot | ${o.calls} | ${k(o.inputTokens)} / ${k(o.outputTokens)} | ${sec(o.ms)} | ${o.nodes} | ${o.relations} | ${hit(o.quoteHitRateTranscript)} | ${loss} |`);
    }
  }
  L.push('');

  L.push('## staged 质量报告（Stage 4）', '');
  L.push('| 会议 | 引文命中（按 anchor） | 关系填充率 | 丢弃 节点/字段/关系 | 修复调用 |');
  L.push('|---|---:|---:|---|---:|');
  for (const r of rows.filter((x) => x.staged.ok)) {
    const s = r.staged;
    L.push(`| ${r.title.slice(0, 24)} | ${pct(s.quoteHitRateAnchored)} | ${pct(s.relationFillRate)} | ${s.dropped.nodes} / ${s.dropped.fields} / ${s.dropped.relations} | ${s.retryCalls} |`);
  }
  L.push('');

  const fulls = rows.filter((r) => r.staged.ok && r.staged.full);
  if (meta.full && fulls.length > 0) {
    L.push('## 全流程（Stage 2 / 3 / 5）', '');
    L.push('| 会议 | 调用 S1 / S4 / S2 / S3 / S5 | L2 候选 → 关系（待确认） | L2 填充率 | Stage 3 分路 成功/总 | Stage 3 关系 | Stage 3 填充率 | Stage 5 analysis / 叙述 |');
    L.push('|---|---|---:|---:|---:|---:|---:|---|');
    for (const r of fulls) {
      const f = r.staged.full!;
      const c = f.callsByStage;
      const l2 = f.l2.error ? `❌ ${f.l2.error.slice(0, 40)}` : f.l2.skipped ? `跳过：${f.l2.skipped}` : `${f.l2.candidates} → ${f.l2.edges}（${f.l2.proposed}）`;
      const s3 = f.stage3.error ? `❌ ${f.stage3.error.slice(0, 40)}` : `${f.stage3.groups - f.stage3.failedGroups}/${f.stage3.groups}`;
      const s5 = f.stage5.error ? `❌ ${f.stage5.error.slice(0, 40)}` : `${f.stage5.analysis ?? '—'} / ${f.stage5.narrative ?? '—'}`;
      L.push(`| ${r.title.slice(0, 24)} | ${c.stage1} / ${c.stage4} / ${c.stage2} / ${c.stage3} / ${c.stage5} | ${l2} | ${pct(f.l2.fillRate)} | ${s3} | ${f.stage3.relations} | ${pct(f.stage3.fillRate)} | ${s5} |`);
    }
    L.push('');
  }

  const ok = rows.filter((r) => r.staged.ok);
  const withO = ok.filter((r) => r.oneshot);
  L.push('## 汇总', '');
  L.push(`共 ${rows.length} 场，staged 成功 ${ok.length} 场；下表只统计两边都有结果的 ${withO.length} 场。`, '');
  L.push('| 指标 | staged | oneshot |');
  L.push('|---|---:|---:|');
  L.push(`| LLM 调用 | ${sum(withO, (r) => r.staged.calls)} | ${sum(withO, (r) => r.oneshot!.calls)} |`);
  L.push(`| 输入 token | ${k(sum(withO, (r) => r.staged.inputTokens))} | ${k(sum(withO, (r) => r.oneshot!.inputTokens))} |`);
  if (withO.some((r) => (r.staged.cacheReadTokens ?? 0) > 0)) {
    L.push(`| 其中命中前缀缓存 | ${k(sum(withO, (r) => r.staged.cacheReadTokens ?? 0))} | – |`);
  }
  L.push(`| 输出 token | ${k(sum(withO, (r) => r.staged.outputTokens))} | ${k(sum(withO, (r) => r.oneshot!.outputTokens))} |`);
  L.push(`| 耗时合计 | ${sec(sum(withO, (r) => r.staged.ms))} | ${sec(sum(withO, (r) => r.oneshot!.ms))} |`);
  L.push(`| 引文命中（全文逐字，合并计算） | ${hit(pooled(withO.map((r) => r.staged.quoteHitRateTranscript)))} | ${hit(pooled(withO.map((r) => r.oneshot!.quoteHitRateTranscript)))} |`);
  L.push(`| 节点之间的显式关系${meta.full ? '（L1）' : ''} | ${sum(withO, (r) => r.staged.relations)} | ${sum(withO, (r) => r.oneshot!.relations)} |`);
  if (meta.full) {
    L.push(`| L2 关系（跨会议，含待确认） | ${sum(withO, (r) => r.staged.full?.l2.edges ?? 0)} | 0 |`);
    L.push(`| Stage 3 关系（解读层 → 骨架） | ${sum(withO, (r) => r.staged.full?.stage3.relations ?? 0)} | 0 |`);
  }
  L.push(`| 输出截断场次 | 0 | ${withO.filter((r) => r.oneshot!.loss.outputTruncated).length} |`);
  L.push(`| 转写被压缩场次 | 0 | ${withO.filter((r) => r.oneshot!.loss.condensed).length} |`);
  L.push('');

  L.push('## 方法', '');
  L.push('- **引文命中（全文）**：引文去掉空白、标点、全半角差异后，是否作为连续片段出现在转写全文里。staged 取 Stage 1 原始输出（Stage 4 修复前），oneshot 取 `mn_runs.metadata.oneshotRaw` 中所有 `quote` 字段；没有保存原始输出的 oneshot 运行记为「—」。');
  L.push('- **引文命中（按 anchor）**：Stage 4 的最终口径，引文必须出现在它声明的 anchor turn 里；修复后仍不合格的引文置空、不算命中。');
  L.push('- **关系填充率**：决策 / 承诺 / 假设 / 问题 / 风险中，至少参与 1 条 L1 关系的节点占比。');
  L.push('- **oneshot 节点 / 关系**：本场由 persistClaudeAxes 写入（`source` 为 `API Oneshot` 或早期的 `claude_cli`，后者与 claude-cli 模式共用、可能混有 claude-cli 运行的结果）的决策 / 承诺 / 假设 / 问题有效节点数；关系 = `based_on_ids` / `underpins_decision_ids` 非空的条目数。');
  L.push('- **oneshot 截断**：输出 token ≥ `MN_ONESHOT_MAX_TOKENS`（默认 16384）或 `oneshotRawTruncated=true`；转写超过 `MN_ONESHOT_TRANSCRIPT_MAX_CHARS`（默认 12 万字）时按 `condenseTranscriptForOneshot` 的头尾保留规则估算丢弃比例。');
  L.push('- **口径差异**：oneshot 一次产出 16 个轴（含解读层），staged 这里只有骨架层，所以 token / 节点数不是同等工作量的对比；关注点是截断、丢失、引文可信度和关系是否显式存在。');
  for (const n of meta.notes ?? []) L.push(`- ${n}`);
  L.push('');
  return L.join('\n');
}
