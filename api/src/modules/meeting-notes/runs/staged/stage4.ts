// runs/staged/stage4.ts — Stage 4 校验（纯代码，ADR-005 §6 Stage 4 / G1.5）
//
// 1. 代码规整（不需要 LLM）：
//    - 枚举（evidenceGrade / category / severity）非法 → 丢节点；空文本 → 丢节点
//    - 数值区间：confidence ∉ [0,1] → 置空；due 不是合法日期 → 置空
//    - refId 不在注册表 → 置空（保留名字，交给 Stage 1.5 按名字解析）
//    - 关系：端点必须是现存节点（about 的终点必须是注册表主体 E:xx），方向必须符合关系目录
// 2. 证据校验：
//    - anchorTurns 只保留存在的 turn；一个都不剩 → 记 anchorTurns failure
//    - quote 必须逐字出现在 anchor turn 原文里（忽略空白 / 标点 / 全半角差异，可跨相邻 anchor）→ 否则记 quote failure
// 3. 不合格字段打回 LLM 修复（每个字段只修 1 次；按 MN_STAGED_STAGE4_BATCH 条一批调用，默认 10，截断输出抢救完整条目）；仍不合格：quote 置空，anchor 无效的节点/关系丢弃（连带关系）
// 4. 产出 qualityReport：引文命中率、关系填充率、丢弃数、重试统计
//
// 说明：ADR 把 Stage 4 放在 Stage 3 之后；Phase 1 没有 Stage 3，先在 Stage 1 → 1.5 之间校验骨架，
// 保证落库的节点都有有效证据。Stage 3 产出接入后复用同一套校验。

import type { MeetingNotesDeps } from '../../types.js';
import { safeJsonParse } from '../../axes/_shared.js';
import { extractAnchorTurns, textSimilarity } from '../nodeIdentity.js';
import { renderTurn, type Stage0Result } from './stage0.js';
import type { MergedSkeleton, SkRef } from './stage1.js';

export const STAGE4_VERSION = 'stage4@v1';

type NodeKey = 'decisions' | 'commitments' | 'assumptions' | 'openQuestions' | 'risks' | 'claims' | 'stances';
const NODE_KEYS: NodeKey[] = ['decisions', 'commitments', 'assumptions', 'openQuestions', 'risks', 'claims', 'stances'];
const STANCES = new Set(['support', 'oppose', 'concern', 'conditional', 'proposal']);

const GRADES = new Set(['A', 'B', 'C', 'D']);
const CATEGORIES = new Set(['strategic', 'analytical', 'governance', 'operational']);
const SEVERITIES = new Set(['low', 'med', 'high', 'critical']);

/** L1 关系方向（按 localId 前缀：D/C/A/Q/R/K；E = 注册表主体） */
const REL_DIRECTIONS: Record<string, Array<[string, string]>> = {
  underpins: [['A', 'D']],
  implements: [['C', 'D']],
  blocks: [['Q', 'D']],
  resolves: [['D', 'Q']],
  threatens: [['R', 'D'], ['R', 'A']],
  inverse_of: [['R', 'A'], ['A', 'R']],
  about: [['D', 'E'], ['C', 'E'], ['A', 'E'], ['Q', 'E'], ['R', 'E'], ['K', 'E']],
};

// ---------- 引文匹配 ----------

/** 归一化：NFKC（全角→半角）、去空白、去标点符号 */
export function normalizeQuoteText(s: string): string {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .toLowerCase();
}

/** quote 是否逐字出现在 anchor turn 原文（按顺序拼接，可跨相邻 turn）里 */
export function quoteMatches(quote: string | null | undefined, turnTexts: string[]): boolean {
  const q = normalizeQuoteText(quote ?? '');
  if (q.length < 2) return false;
  const hay = turnTexts.map(normalizeQuoteText).join('');
  return hay.includes(q);
}

// ---------- 类型 ----------

export interface Stage4Failure {
  /** 节点 localId（D01…）或关系 id（L01…） */
  id: string;
  kind: NodeKey | 'relations';
  field: 'quote' | 'anchorTurns';
  reason: string;
  /** 内部：指向骨架中的对象 */
  target: { anchorTurns: number[]; quote?: string | null };
}

export interface QualityReport {
  version: string;
  quotes: { checked: number; matchedFirstPass: number; matched: number; hitRate: number | null };
  anchors: { invalidRemoved: number };
  relations: { total: number; kept: number; fillRate: number | null };
  dropped: { nodes: number; fields: number; relations: number };
  retry: { attempted: number; fixed: number; calls: number };
  issues: string[];
}

export interface ValidateResult {
  skeleton: MergedSkeleton;
  failures: Stage4Failure[];
  report: QualityReport;
}

interface Counters {
  checked: number;
  matchedFirstPass: number;
  invalidRemoved: number;
  relationsTotal: number;
  droppedNodes: number;
  droppedFields: number;
  droppedRelations: number;
  issues: string[];
}

function textOf(kind: NodeKey, n: any): string {
  return String(kind === 'decisions' ? n?.title ?? '' : n?.text ?? '').trim();
}

function isValidDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function turnTexts(stage0: Stage0Result, anchors: number[]): string[] {
  return [...anchors].sort((a, b) => a - b).map((n) => stage0.turns[n - 1]?.text ?? '');
}

function validAnchors(stage0: Stage0Result, anchors: unknown): { kept: number[]; removed: number } {
  const arr = extractAnchorTurns({ anchorTurns: Array.isArray(anchors) ? anchors : [] });
  const max = stage0.turns.length;
  const kept = Array.from(new Set(arr.filter((n) => n >= 1 && n <= max))).sort((a, b) => a - b);
  return { kept, removed: arr.length - kept.length };
}

// ---------- 第一遍：代码规整 + 证据检查 ----------

export function validateSkeleton(input: MergedSkeleton, stage0: Stage0Result): ValidateResult {
  const sk: MergedSkeleton = structuredClone(input);
  sk.stances ??= [];
  sk.agendaItems ??= [];
  const c: Counters = {
    checked: 0, matchedFirstPass: 0, invalidRemoved: 0, relationsTotal: sk.relations.length,
    droppedNodes: 0, droppedFields: 0, droppedRelations: 0, issues: [],
  };
  const refs = stage0.refMap;
  const knownRef = (r: string | null | undefined) => !!r && (!!refs.people[r] || !!refs.entities[r]);
  const fixRef = (id: string, field: string, ref: SkRef | null | undefined) => {
    if (ref && ref.refId && !knownRef(ref.refId)) {
      c.issues.push(`${id}.${field} refId ${ref.refId} 不在注册表，已置空`);
      ref.refId = null;
      c.droppedFields += 1;
    }
  };

  // 输入里的非空引文总数（命中率分母）
  for (const k of NODE_KEYS) for (const n of (sk[k] ?? []) as any[]) if (n.quote) c.checked += 1;
  for (const r of sk.relations) if (r.quote) c.checked += 1;

  // 1) 枚举 / 区间 / refId
  for (const k of NODE_KEYS) {
    const kept: any[] = [];
    for (const n of (sk[k] ?? []) as any[]) {
      const id = String(n.localId);
      let bad: string | null = textOf(k, n) ? null : '文本为空';
      if (!bad && k === 'assumptions' && !GRADES.has(n.evidenceGrade)) bad = `evidenceGrade=${n.evidenceGrade}`;
      if (!bad && k === 'openQuestions' && !CATEGORIES.has(n.category)) bad = `category=${n.category}`;
      if (!bad && k === 'risks' && !SEVERITIES.has(n.severity)) bad = `severity=${n.severity}`;
      if (!bad && k === 'stances' && !STANCES.has(n.stance)) bad = `stance=${n.stance}`;
      if (!bad && k === 'stances' && !n.person?.name && !n.person?.refId) bad = '立场没有归属人';
      if (bad) {
        c.issues.push(`${id} 丢弃：${bad}`);
        c.droppedNodes += 1;
        continue;
      }
      if (k === 'decisions' && n.confidence != null && !(Number.isFinite(n.confidence) && n.confidence >= 0 && n.confidence <= 1)) {
        c.issues.push(`${id}.confidence=${n.confidence} 越界，已置空`);
        n.confidence = null;
        c.droppedFields += 1;
      }
      if (k === 'commitments' && n.due != null && !isValidDate(String(n.due))) {
        c.issues.push(`${id}.due=${n.due} 不是合法日期，已置空`);
        n.due = null;
        c.droppedFields += 1;
      }
      if (k === 'decisions') fixRef(id, 'proposer', n.proposer);
      if (k === 'commitments' || k === 'openQuestions') fixRef(id, 'owner', n.owner);
      if (k === 'claims') fixRef(id, 'speaker', n.speaker);
      if (k === 'stances') fixRef(id, 'person', n.person);
      if (k === 'risks') (n.about ?? []).forEach((r: SkRef, i: number) => fixRef(id, `about[${i}]`, r));
      kept.push(n);
    }
    (sk as any)[k] = kept;
  }

  // 2) 节点证据
  const failures: Stage4Failure[] = [];
  for (const k of NODE_KEYS) {
    for (const n of (sk[k] ?? []) as any[]) checkEvidence(stage0, k, String(n.localId), n, failures, c, true);
  }

  // 3) 关系完整性 + 证据（节点证据失败的暂不连带，等重试结果）
  pruneRelations(sk, stage0, c);
  sk.relations.forEach((r, i) => checkEvidence(stage0, 'relations', `L${String(i + 1).padStart(2, '0')}`, r, failures, c, true));

  return { skeleton: sk, failures, report: buildReport(sk, c, { attempted: 0, fixed: 0, calls: 0 }, true) };
}

function checkEvidence(
  stage0: Stage0Result,
  kind: NodeKey | 'relations',
  id: string,
  target: any,
  failures: Stage4Failure[],
  c: Counters,
  firstPass: boolean,
): void {
  const { kept, removed } = validAnchors(stage0, target.anchorTurns);
  if (removed > 0 && firstPass) {
    c.invalidRemoved += removed;
    c.issues.push(`${id} anchorTurns 剔除 ${removed} 个不存在的 turn`);
  }
  target.anchorTurns = kept;
  if (kept.length === 0) {
    failures.push({ id, kind, field: 'anchorTurns', reason: '没有指向存在的 turn', target });
    return;
  }
  if (target.quote) {
    if (quoteMatches(target.quote, turnTexts(stage0, kept))) {
      if (firstPass) c.matchedFirstPass += 1;
    } else {
      failures.push({ id, kind, field: 'quote', reason: '引文与 anchor 原文不一致', target });
    }
  }
}

function nodeIdSet(sk: MergedSkeleton): Set<string> {
  const s = new Set<string>();
  for (const k of NODE_KEYS) for (const n of (sk[k] ?? []) as any[]) s.add(String(n.localId));
  return s;
}

/** 关系完整性：端点存在 + 方向符合目录；不合格的丢弃 */
function pruneRelations(sk: MergedSkeleton, stage0: Stage0Result, c: Counters): void {
  const ids = nodeIdSet(sk);
  const kept = sk.relations.filter((r) => {
    const src = String(r.src);
    const dst = String(r.dst);
    const dstIsEntity = /^E:\d+$/i.test(dst);
    let bad: string | null = null;
    if (!ids.has(src)) bad = `src ${src} 不存在`;
    else if (dstIsEntity ? !stage0.refMap.entities[dst.toUpperCase()] : !ids.has(dst)) bad = `dst ${dst} 不存在`;
    else {
      const pair: [string, string] = [src[0].toUpperCase(), dstIsEntity ? 'E' : dst[0].toUpperCase()];
      const allowed = REL_DIRECTIONS[r.rel] ?? [];
      if (!allowed.some(([a, b]) => a === pair[0] && b === pair[1])) bad = `${r.rel} 不允许 ${pair[0]}→${pair[1]}`;
    }
    if (bad) {
      c.issues.push(`关系 ${src}-${r.rel}->${dst} 丢弃：${bad}`);
      c.droppedRelations += 1;
      return false;
    }
    return true;
  });
  sk.relations = kept;
}

/**
 * 议程项收尾（ADR-007 G6.1）：节点丢弃后去掉悬空的 topics；议程项 anchor 只留存在的 turn，
 * 一个不剩就用挂靠节点的 anchor 并集；没有节点挂靠的议程项丢弃。
 */
export function pruneAgenda(sk: MergedSkeleton, stage0: Stage0Result, c?: Counters): void {
  const items = sk.agendaItems ?? [];
  const ids = new Set(items.map((t) => t.localId));
  const used = new Map<string, Set<number>>();
  for (const k of NODE_KEYS) {
    for (const n of ((sk as unknown as Record<NodeKey, Array<{ topics?: string[]; anchorTurns: number[] }> | undefined>)[k] ?? [])) {
      if (!n.topics?.length) continue;
      n.topics = n.topics.filter((t) => ids.has(t));
      for (const t of n.topics) {
        const set = used.get(t) ?? used.set(t, new Set()).get(t)!;
        for (const a of n.anchorTurns) set.add(a);
      }
    }
  }
  const kept = [];
  for (const t of items) {
    const nodeAnchors = used.get(t.localId);
    if (!nodeAnchors) {
      c?.issues.push(`${t.localId} 议程项没有节点挂靠，已丢弃`);
      continue;
    }
    const { kept: anchors } = validAnchors(stage0, t.anchorTurns);
    t.anchorTurns = anchors.length ? anchors : [...nodeAnchors].sort((a, b) => a - b);
    if (t.quote && !quoteMatches(t.quote, turnTexts(stage0, t.anchorTurns))) t.quote = null;
    kept.push(t);
  }
  sk.agendaItems = kept;
}

function buildReport(sk: MergedSkeleton, c: Counters, retry: QualityReport['retry'], firstPass = false): QualityReport {
  let matched = 0;
  for (const k of NODE_KEYS) for (const n of (sk[k] ?? []) as any[]) if (n.quote) matched += 1;
  for (const r of sk.relations) if (r.quote) matched += 1;
  // 第一遍（还有待处理的 failure）：只算已经命中的
  if (firstPass) matched = c.matchedFirstPass;
  const linked = new Set<string>();
  for (const r of sk.relations) {
    linked.add(String(r.src));
    linked.add(String(r.dst));
  }
  let nodes = 0;
  let filled = 0;
  for (const k of NODE_KEYS) {
    if (k === 'claims' || k === 'stances') continue;
    for (const n of (sk[k] ?? []) as any[]) {
      nodes += 1;
      if (linked.has(String(n.localId))) filled += 1;
    }
  }
  const round = (x: number) => Math.round(x * 1000) / 1000;
  return {
    version: STAGE4_VERSION,
    quotes: {
      checked: c.checked,
      matchedFirstPass: c.matchedFirstPass,
      matched,
      hitRate: c.checked > 0 ? round(matched / c.checked) : null,
    },
    anchors: { invalidRemoved: c.invalidRemoved },
    relations: { total: c.relationsTotal, kept: sk.relations.length, fillRate: nodes > 0 ? round(filled / nodes) : null },
    dropped: { nodes: c.droppedNodes, fields: c.droppedFields, relations: c.droppedRelations },
    retry,
    issues: c.issues.slice(0, 50),
  };
}

// ---------- 修复重试 ----------

export function buildRepairSystemPrompt(): string {
  return `你是会议纪要的「证据校对器」。下面每一条抽取结果的证据不合格（anchorTurns 指向的发言不存在，或 quote 不是原话）。
请对照给出的转写片段逐条修正，只输出 JSON：
{"fixes":[{"id":"D01","anchorTurns":[12],"quote":"逐字引文"}]}

规则：
1. anchorTurns 填片段里 [#tN …] 的 N，必须是真正支撑这一条的发言。
2. quote 必须是对应发言里逐字连续的原话片段（≤80字），不改写、不拼接、不加省略号；找不到原话就填 null。
3. 某一条在片段里确实找不到证据，就不要输出这一条。`;
}

function candidateTurns(stage0: Stage0Result, f: Stage4Failure, text: string): number[] {
  if (f.field === 'quote' && f.target.anchorTurns.length > 0) {
    const s = new Set<number>();
    for (const n of f.target.anchorTurns) for (const d of [-1, 0, 1]) s.add(n + d);
    return [...s].filter((n) => n >= 1 && n <= stage0.turns.length).sort((a, b) => a - b);
  }
  // anchor 无效：按文本 / 引文相似度挑最像的 5 条发言
  const probe = `${text} ${f.target.quote ?? ''}`;
  return stage0.turns
    .map((t) => ({ n: t.n, s: textSimilarity(probe, t.text) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, 5)
    .map((x) => x.n)
    .sort((a, b) => a - b);
}

function failureText(sk: MergedSkeleton, f: Stage4Failure): string {
  if (f.kind === 'relations') {
    const r = f.target as any;
    return `${r.src} ${r.rel} ${r.dst}`;
  }
  return textOf(f.kind, f.target);
}

export function buildRepairUserPrompt(sk: MergedSkeleton, stage0: Stage0Result, failures: Stage4Failure[]): string {
  const blocks = failures.map((f) => {
    const text = failureText(sk, f);
    const turns = candidateTurns(stage0, f, text).map((n) => renderTurn(stage0.turns[n - 1]));
    return [
      `### ${f.id}（${f.field}：${f.reason}）`,
      `内容：${text}`,
      `当前 anchorTurns：${JSON.stringify(f.target.anchorTurns)}；当前 quote：${f.target.quote ? JSON.stringify(f.target.quote) : 'null'}`,
      '转写片段：',
      ...turns,
    ].join('\n');
  });
  return blocks.join('\n\n');
}

/** 修复调用每批条数（MN_STAGED_STAGE4_BATCH，默认 10） */
export function repairBatchSizeFromEnv(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.MN_STAGED_STAGE4_BATCH);
  return Number.isInteger(n) && n >= 1 ? n : 10;
}

/** 输出被截断（不是合法 JSON）时，取出所有已经完整输出的 {"id": …} 对象 */
export function salvageFixes(raw: string): Array<{ id?: unknown; anchorTurns?: unknown; quote?: unknown }> {
  const out: Array<{ id?: unknown; anchorTurns?: unknown; quote?: unknown }> = [];
  const re = /\{[^{}]*"id"\s*:[^{}]*\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    try {
      const o = JSON.parse(m[0]);
      if (o && typeof o.id === 'string') out.push(o);
    } catch { /* 不完整，跳过 */ }
  }
  return out;
}

export interface Stage4Result {
  skeleton: MergedSkeleton;
  report: QualityReport;
}

/** 校验 + 按批修复（每个字段只修 1 次）+ 丢弃仍不合格的字段 */
export async function runStage4(
  deps: Pick<MeetingNotesDeps, 'llm'>,
  args: { skeleton: MergedSkeleton; stage0: Stage0Result; retry?: boolean; maxTokens?: number; batchSize?: number },
): Promise<Stage4Result> {
  const { stage0 } = args;
  const v = validateSkeleton(args.skeleton, stage0);
  const sk = v.skeleton;
  // 从第一遍报告恢复计数器
  const c: Counters = {
    checked: v.report.quotes.checked,
    matchedFirstPass: v.report.quotes.matchedFirstPass,
    invalidRemoved: v.report.anchors.invalidRemoved,
    relationsTotal: v.report.relations.total,
    droppedNodes: v.report.dropped.nodes,
    droppedFields: v.report.dropped.fields,
    droppedRelations: v.report.dropped.relations,
    issues: [...v.report.issues],
  };
  const retry = { attempted: 0, fixed: 0, calls: 0 };
  let failures = v.failures;

  if (failures.length > 0 && args.retry !== false) {
    retry.attempted = failures.length;
    let fixes: Array<{ id?: unknown; anchorTurns?: unknown; quote?: unknown }> = [];
    // 按批修复（默认每批 ≤10 条）：一次塞 30+ 条时输出容易被 maxTokens 截断、整批不可解析（G1.6 实测）
    const size = Math.max(1, args.batchSize ?? repairBatchSizeFromEnv());
    for (let i = 0; i < failures.length; i += size) {
      const batch = failures.slice(i, i + size);
      retry.calls += 1;
      try {
        const raw = String(
          (await deps.llm.completeWithSystem(buildRepairSystemPrompt(), buildRepairUserPrompt(sk, stage0, batch), {
            temperature: 0.1,
            maxTokens: args.maxTokens ?? 3000,
            responseFormat: 'json',
          })) ?? '',
        );
        const j = safeJsonParse<any>(raw, null);
        if (j && Array.isArray(j.fixes)) fixes = fixes.concat(j.fixes);
        else {
          const salvaged = salvageFixes(raw);
          if (salvaged.length > 0) {
            fixes = fixes.concat(salvaged);
            c.issues.push(`Stage 4 修复输出被截断，抢救 ${salvaged.length} 条`);
          } else c.issues.push('Stage 4 修复输出不可解析');
        }
      } catch (e) {
        c.issues.push(`Stage 4 修复调用失败：${(e as Error).message}`);
      }
    }
    const byId = new Map<string, (typeof fixes)[number]>();
    for (const f of fixes) if (f && typeof f.id === 'string') byId.set(f.id.trim().toUpperCase(), f);

    const still: Stage4Failure[] = [];
    for (const f of failures) {
      const fix = byId.get(f.id.toUpperCase());
      if (fix) {
        if (fix.anchorTurns != null) f.target.anchorTurns = validAnchors(stage0, fix.anchorTurns).kept;
        if (fix.quote !== undefined) f.target.quote = typeof fix.quote === 'string' && fix.quote.trim() ? fix.quote.trim() : null;
      }
      const after: Stage4Failure[] = [];
      checkEvidence(stage0, f.kind, f.id, f.target, after, c, false);
      // anchor 修好但引文仍不对：只丢引文字段，节点保留
      const resolved = after.length === 0 && !(f.field === 'quote' && !f.target.quote);
      if (resolved) retry.fixed += 1;
      else still.push(after[0] ?? f);
    }
    failures = still;
  }

  // 丢弃仍不合格的：quote → 置空；anchorTurns → 丢节点 / 关系
  const dropNodes = new Set<object>();
  const dropRels = new Set<object>();
  for (const f of failures) {
    if (f.field === 'quote') {
      f.target.quote = null;
      c.droppedFields += 1;
      c.issues.push(`${f.id}.quote 仍不合格，已丢弃`);
    } else if (f.kind === 'relations') {
      dropRels.add(f.target);
    } else {
      dropNodes.add(f.target);
      c.issues.push(`${f.id} 没有有效证据，已丢弃`);
    }
  }
  if (dropNodes.size > 0) {
    for (const k of NODE_KEYS) {
      const before = ((sk[k] ?? []) as any[]).length;
      (sk as any)[k] = ((sk[k] ?? []) as any[]).filter((n) => !dropNodes.has(n));
      c.droppedNodes += before - (sk[k] as any[]).length;
    }
  }
  if (dropRels.size > 0) {
    const before = sk.relations.length;
    sk.relations = sk.relations.filter((r) => !dropRels.has(r));
    c.droppedRelations += before - sk.relations.length;
  }
  pruneRelations(sk, stage0, c);
  pruneAgenda(sk, stage0, c);
  return { skeleton: sk, report: buildReport(sk, c, retry) };
}
