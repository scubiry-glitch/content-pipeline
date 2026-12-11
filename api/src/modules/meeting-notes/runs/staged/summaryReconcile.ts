// runs/staged/summaryReconcile.ts — 逐字稿 + 纪要对账（G6.2）
//
// Stage 1 只从逐字稿抽取；本模块再用一次 LLM 调用把会后纪要对照骨架：
// 已覆盖的只计数，纪要补漏的内容作为「纪要补充」节点，说法矛盾的记下来供复核。
// 纪要原文片段必须能在纪要里找到，找不到的条目丢弃。

import { z } from 'zod';
import type { MeetingNotesDeps } from '../../types.js';
import { safeJsonParse } from '../../axes/_shared.js';
import type { Skeleton } from './stage1.js';
import {
  SUMMARY_RECONCILE_PROMPT_VERSION,
  buildSummaryReconcileSystemPrompt,
  buildSummaryReconcileUserPrompt,
  type ReconcileNodeDigest,
} from './prompts/summaryReconcile.js';

const ADD_KINDS = ['decision', 'commitment', 'question', 'risk', 'claim'] as const;
export type SummaryAdditionKind = typeof ADD_KINDS[number];

const AdditionSchema = z.object({
  kind: z.enum(ADD_KINDS),
  text: z.string().min(1),
  owner: z.string().nullable().optional(),
  due: z.string().nullable().optional(),
  topic: z.string().nullable().optional(),
  newTopic: z.string().nullable().optional(),
  quote: z.string().min(1),
});
const CoveredSchema = z.object({ quote: z.string().min(1), nodeIds: z.array(z.string()).min(1), detail: z.string().nullable().optional() });
const ConflictSchema = z.object({ nodeId: z.string().min(1), quote: z.string().min(1), note: z.string().min(1) });

export type SummaryAddition = z.infer<typeof AdditionSchema>;
export type SummaryCovered = z.infer<typeof CoveredSchema>;
export type SummaryConflict = z.infer<typeof ConflictSchema>;

export interface SummaryReconcileResult {
  promptVersion: string;
  covered: SummaryCovered[];
  additions: SummaryAddition[];
  conflicts: SummaryConflict[];
  issues: string[];
  error: string | null;
}

export function reconcileDigest(sk: Skeleton): ReconcileNodeDigest[] {
  const topic = (n: { topics?: string[] }) => n.topics?.[0] ?? null;
  return [
    ...sk.decisions.map((n) => ({ id: n.localId, kind: 'decision' as const, text: n.title, topic: topic(n), person: n.proposer?.name ?? null, due: null })),
    ...sk.commitments.map((n) => ({ id: n.localId, kind: 'commitment' as const, text: n.text, topic: topic(n), person: n.owner?.name ?? null, due: n.due ?? null })),
    ...sk.assumptions.map((n) => ({ id: n.localId, kind: 'assumption' as const, text: n.text, topic: topic(n), person: null, due: null })),
    ...sk.openQuestions.map((n) => ({ id: n.localId, kind: 'question' as const, text: n.text, topic: topic(n), person: n.owner?.name ?? null, due: null })),
    ...sk.risks.map((n) => ({ id: n.localId, kind: 'risk' as const, text: n.text, topic: topic(n), person: null, due: null })),
    ...sk.claims.map((n) => ({ id: n.localId, kind: 'claim' as const, text: n.text, topic: topic(n), person: n.speaker?.name ?? null, due: null })),
  ];
}

/** 去空白和常见标点后比较，容忍模型对纪要原文的空格 / 标点微调 */
function squash(s: string): string {
  return s.replace(/[\s*_#>`"“”'‘’「」『』：:，,。．.；;、（）()【】\[\]-]/g, '');
}

export function quoteInSummary(quote: string, summarySquashed: string): boolean {
  const q = squash(quote);
  return q.length >= 4 && summarySquashed.includes(q);
}

export function parseSummaryReconcile(raw: string, ctx: { summary: string; nodeIds: Set<string>; topicIds: Set<string> }): Omit<SummaryReconcileResult, 'promptVersion' | 'error'> {
  const issues: string[] = [];
  const j = safeJsonParse<Record<string, unknown>>(raw, {});
  const sq = squash(ctx.summary);
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  const covered: SummaryCovered[] = [];
  for (const it of list(j.covered)) {
    const p = CoveredSchema.safeParse(it);
    if (!p.success) { issues.push('covered 条目格式不对，丢弃'); continue; }
    const ids = p.data.nodeIds.map((x) => x.trim().toUpperCase()).filter((x) => ctx.nodeIds.has(x));
    if (!ids.length) { issues.push(`covered 指向不存在的节点：${p.data.nodeIds.join(',')}`); continue; }
    covered.push({ ...p.data, nodeIds: ids });
  }
  const additions: SummaryAddition[] = [];
  for (const it of list(j.additions)) {
    const p = AdditionSchema.safeParse(it);
    if (!p.success) { issues.push('additions 条目格式不对，丢弃'); continue; }
    if (!quoteInSummary(p.data.quote, sq)) { issues.push(`additions 原文在纪要里找不到：${p.data.quote.slice(0, 30)}`); continue; }
    const topic = p.data.topic?.trim().toUpperCase() || null;
    additions.push({
      ...p.data,
      topic: topic && ctx.topicIds.has(topic) ? topic : null,
      newTopic: topic && ctx.topicIds.has(topic) ? null : p.data.newTopic?.trim() || null,
    });
  }
  const conflicts: SummaryConflict[] = [];
  for (const it of list(j.conflicts)) {
    const p = ConflictSchema.safeParse(it);
    if (!p.success) { issues.push('conflicts 条目格式不对，丢弃'); continue; }
    const id = p.data.nodeId.trim().toUpperCase();
    if (!ctx.nodeIds.has(id)) { issues.push(`conflicts 指向不存在的节点：${p.data.nodeId}`); continue; }
    if (!quoteInSummary(p.data.quote, sq)) { issues.push(`conflicts 原文在纪要里找不到：${p.data.quote.slice(0, 30)}`); continue; }
    conflicts.push({ ...p.data, nodeId: id });
  }
  return { covered, additions, conflicts, issues };
}

export const RECONCILE_RETRY_DELAY_MS = 20_000;

export async function reconcileSummary(
  deps: Pick<MeetingNotesDeps, 'llm'>,
  args: { title: string; skeleton: Skeleton; summary: string; maxTokens?: number; retryDelayMs?: number },
): Promise<SummaryReconcileResult> {
  const sk = args.skeleton;
  const nodes = reconcileDigest(sk);
  const agenda = (sk.agendaItems ?? []).map((a) => ({ id: a.localId, title: a.title }));
  const ctx = { summary: args.summary, nodeIds: new Set(nodes.map((n) => n.id)), topicIds: new Set(agenda.map((a) => a.id)) };
  const empty = { promptVersion: SUMMARY_RECONCILE_PROMPT_VERSION, covered: [], additions: [], conflicts: [], issues: [] };
  // 调用失败（含限流 429）等一会儿重试 1 次；仍失败则本次不对账，run 照常完成
  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, args.retryDelayMs ?? RECONCILE_RETRY_DELAY_MS));
    try {
      const raw = await deps.llm.completeWithSystem(
        buildSummaryReconcileSystemPrompt(),
        buildSummaryReconcileUserPrompt({ title: args.title, agenda, nodes, summary: args.summary }),
        { temperature: 0.1, maxTokens: args.maxTokens ?? 8000, responseFormat: 'json' },
      );
      return { promptVersion: SUMMARY_RECONCILE_PROMPT_VERSION, ...parseSummaryReconcile(String(raw ?? ''), ctx), error: null };
    } catch (e) {
      lastError = (e as Error).message;
    }
  }
  return { ...empty, error: `LLM 调用失败 ${lastError}` };
}

// ---------- 找纪要 ----------

const SUMMARY_TITLE = /纪要|总结|摘要|整理稿|会议记录/;
/** 纪要正文不超过逐字稿的这个比例；更长的多半是同一录音的另一份转写或上 / 下分段 */
export const SUMMARY_MAX_RATIO = 0.6;
export const SUMMARY_MIN_CHARS = 200;

export interface SummaryDoc {
  id: string;
  title: string;
  content: string;
}

export interface SiblingRow {
  id: string;
  title: string | null;
  content: string | null;
}

/** 同一场会议的其他文档里挑纪要：标题像纪要、正文明显短于逐字稿；多份取最长 */
export function pickSummarySibling(transcriptChars: number, rows: SiblingRow[]): SummaryDoc | null {
  const ok = rows
    .map((r) => ({ id: r.id, title: String(r.title ?? ''), content: String(r.content ?? '').trim() }))
    .filter((r) => SUMMARY_TITLE.test(r.title)
      && r.content.length >= SUMMARY_MIN_CHARS
      && r.content.length <= transcriptChars * SUMMARY_MAX_RATIO)
    .sort((a, b) => b.content.length - a.content.length);
  return ok[0] ?? null;
}

export async function findSummarySibling(
  db: Pick<MeetingNotesDeps['db'], 'query'>,
  meetingId: string,
  transcriptChars: number,
): Promise<SummaryDoc | null> {
  const r = await db.query(
    `SELECT a.id::text AS id, a.title, a.content
       FROM mn_meeting_same_as s
       JOIN assets a ON a.id::text = s.meeting_id::text
      WHERE s.canonical_meeting_id::text = $1 AND s.meeting_id::text <> $1`,
    [meetingId],
  );
  return pickSummarySibling(transcriptChars, (r.rows ?? []) as SiblingRow[]);
}

// ---------- 并入骨架 ----------

const ADD_TARGET: Record<SummaryAdditionKind, { key: 'decisions' | 'commitments' | 'openQuestions' | 'risks' | 'claims'; prefix: string }> = {
  decision: { key: 'decisions', prefix: 'D' },
  commitment: { key: 'commitments', prefix: 'C' },
  question: { key: 'openQuestions', prefix: 'Q' },
  risk: { key: 'risks', prefix: 'R' },
  claim: { key: 'claims', prefix: 'K' },
};

function nextId(prefix: string, existing: Array<{ localId: string }>): string {
  const max = existing.reduce((m, n) => {
    const x = new RegExp(`^${prefix}(\\d+)$`).exec(n.localId);
    return x ? Math.max(m, Number(x[1])) : m;
  }, 0);
  return `${prefix}${String(max + 1).padStart(2, '0')}`;
}

export interface ApplyReconcileStats {
  added: Record<SummaryAdditionKind, number>;
  newAgendaItems: number;
  conflicts: number;
}

/**
 * 纪要补充 → 骨架节点（origin='summary'，无逐字稿轮次，quote 为空，纪要原文放 summaryQuote）；
 * 说法矛盾 → 写到对应节点的 summaryConflict。原地修改并返回统计。
 */
export function applySummaryReconcile(sk: Skeleton, rec: Pick<SummaryReconcileResult, 'additions' | 'conflicts'>): ApplyReconcileStats {
  const stats: ApplyReconcileStats = { added: { decision: 0, commitment: 0, question: 0, risk: 0, claim: 0 }, newAgendaItems: 0, conflicts: 0 };
  const agenda = (sk.agendaItems ??= []);
  const newTopicIds = new Map<string, string>();
  const topicFor = (a: SummaryAddition): string[] => {
    if (a.topic) return [a.topic];
    const title = a.newTopic?.trim();
    if (!title) return [];
    const key = title.replace(/\s+/g, '');
    let id = newTopicIds.get(key) ?? agenda.find((t) => t.title.replace(/\s+/g, '') === key)?.localId;
    if (!id) {
      id = nextId('T', agenda);
      agenda.push({ localId: id, title, anchorTurns: [], quote: null });
      stats.newAgendaItems += 1;
    }
    newTopicIds.set(key, id);
    return [id];
  };
  for (const a of rec.additions) {
    const t = ADD_TARGET[a.kind];
    const list = sk[t.key] as Array<Record<string, unknown> & { localId: string }>;
    const base = { localId: nextId(t.prefix, list), anchorTurns: [] as number[], quote: null, topics: topicFor(a), origin: 'summary' as const, summaryQuote: a.quote };
    const owner = a.owner?.trim() ? { name: a.owner.trim(), refId: null } : null;
    switch (a.kind) {
      case 'decision': list.push({ ...base, title: a.text, rationale: null, proposer: null, confidence: 0.5 }); break;
      case 'commitment': list.push({ ...base, text: a.text, owner, due: a.due?.trim() || null }); break;
      case 'question': list.push({ ...base, text: a.text, category: 'operational', owner }); break;
      case 'risk': list.push({ ...base, text: a.text, severity: 'med', about: [] }); break;
      case 'claim': list.push({ ...base, text: a.text, speaker: null }); break;
    }
    stats.added[a.kind] += 1;
  }
  const byId = new Map<string, { summaryConflict?: { quote: string; note: string } }>();
  for (const n of [...sk.decisions, ...sk.commitments, ...sk.assumptions, ...sk.openQuestions, ...sk.risks, ...sk.claims]) byId.set(n.localId, n);
  for (const c of rec.conflicts) {
    const n = byId.get(c.nodeId);
    if (!n || n.summaryConflict) continue;
    n.summaryConflict = { quote: c.quote, note: c.note };
    stats.conflicts += 1;
  }
  return stats;
}
