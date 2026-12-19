// runs/staged/stage1.ts — Stage 1 骨架抽取（ADR-005 §6 Stage 1 / G1.3）
//
// - 每个 Stage 0 分段调用一次 LLM（解析失败或调用报错时重试 1 次）
// - 解析：safeJsonParse + 逐条规整 + zod 校验；坏条目丢弃并记 issue，不让整段失败
// - 长会议：各段结果由代码按 anchorTurns 重叠 + 文本相似度合并去重，localId 重编为全局 D01/C01…，
//   关系重映射到全局 id；指向不存在节点的关系丢弃

import { z } from 'zod';
import type { MeetingNotesDeps } from '../../types.js';
import { safeJsonParse } from '../../axes/_shared.js';
import { extractAnchorTurns, numberedWork, textSimilarity } from '../nodeIdentity.js';
import { mandateSchema, separateOrders, takeMandates } from './stageMandates.js';
import type { Stage0Result } from './stage0.js';
import {
  SKELETON_PROMPT_VERSION,
  SKELETON_L1_RELS,
  buildSkeletonSystemPrompt,
  buildSkeletonUserPrompt,
} from './prompts/skeleton.js';
import {
  AGENDA_CONSOLIDATE_PROMPT_VERSION,
  buildAgendaConsolidateSystemPrompt,
  buildAgendaConsolidateUserPrompt,
  type AgendaDigest,
} from './prompts/agendaConsolidate.js';

// ---------- schema ----------

const RefSchema = z.object({ name: z.string(), refId: z.string().nullable() });
// origin / summaryQuote / summaryConflict 由纪要对账（G6.2）在 Stage 4 之后写入，LLM 输出经 normalizeItem 不会带上
const SummaryMark = {
  origin: z.literal('summary').optional(),
  summaryQuote: z.string().optional(),
  summaryConflict: z.object({ quote: z.string(), note: z.string() }).optional(),
};
const Base = { localId: z.string().min(1), anchorTurns: z.array(z.number().int().nonnegative()).min(1), quote: z.string().nullable().optional(), topics: z.array(z.string()).optional(), ...SummaryMark };

const DecisionSchema = z.object({ ...Base, mandate: mandateSchema.nullish(), title: z.string().min(1), rationale: z.string().nullable().optional(), proposer: RefSchema.nullable().optional(), confidence: z.number().min(0).max(1).nullable().optional() });
const CommitmentSchema = z.object({ ...Base, mandate: mandateSchema.nullish(), text: z.string().min(1), owner: RefSchema.nullable(), due: z.string().nullable().optional() });
const AssumptionSchema = z.object({ ...Base, text: z.string().min(1), evidenceGrade: z.enum(['A', 'B', 'C', 'D']) });
const QuestionSchema = z.object({ ...Base, text: z.string().min(1), category: z.enum(['strategic', 'analytical', 'governance', 'operational']), owner: RefSchema.nullable().optional() });
const RiskSchema = z.object({ ...Base, text: z.string().min(1), severity: z.enum(['low', 'med', 'high', 'critical']), about: z.array(RefSchema) });
const StanceSchema = z.object({ ...Base, text: z.string().min(1), person: RefSchema, stance: z.enum(['support', 'oppose', 'concern', 'conditional', 'proposal']), reported: z.boolean().optional() });
const ClaimSchema = z.object({ ...Base, text: z.string().min(1), speaker: RefSchema.nullable().optional() });
const AgendaItemSchema = z.object({ localId: z.string().min(1), title: z.string().min(1), anchorTurns: z.array(z.number().int().nonnegative()).min(1), quote: z.string().nullable().optional() });
const RelationSchema = z.object({ src: z.string().min(1), dst: z.string().min(1), rel: z.enum(SKELETON_L1_RELS), anchorTurns: z.array(z.number().int().nonnegative()).min(1), quote: z.string().nullable().optional() });

export type SkRef = z.infer<typeof RefSchema>;
export type SkDecision = z.infer<typeof DecisionSchema>;
export type SkCommitment = z.infer<typeof CommitmentSchema>;
export type SkAssumption = z.infer<typeof AssumptionSchema>;
export type SkQuestion = z.infer<typeof QuestionSchema>;
export type SkRisk = z.infer<typeof RiskSchema>;
export type SkClaim = z.infer<typeof ClaimSchema>;
export type SkStance = z.infer<typeof StanceSchema>;
export type SkRelation = z.infer<typeof RelationSchema>;
export type SkAgendaItem = z.infer<typeof AgendaItemSchema>;

export interface Skeleton {
  /** stage1@v3：本场议程项（讨论的事情）；节点经 topics 字段挂靠。旧版本输出没有这一项。 */
  agendaItems?: SkAgendaItem[];
  decisions: SkDecision[];
  commitments: SkCommitment[];
  assumptions: SkAssumption[];
  openQuestions: SkQuestion[];
  risks: SkRisk[];
  claims: SkClaim[];
  /** stage1@v3：各方立场，按议程项挂靠。旧版本输出没有这一项。 */
  stances?: SkStance[];
  relations: SkRelation[];
}

export interface MergedSkeleton extends Skeleton {
  droppedRelations: number;
}

export function emptySkeleton(): Skeleton {
  return { agendaItems: [], decisions: [], commitments: [], assumptions: [], openQuestions: [], risks: [], claims: [], stances: [], relations: [] };
}

const NODE_KINDS = [
  { key: 'decisions', prefix: 'D', text: 'title', schema: DecisionSchema },
  { key: 'commitments', prefix: 'C', text: 'text', schema: CommitmentSchema },
  { key: 'assumptions', prefix: 'A', text: 'text', schema: AssumptionSchema },
  { key: 'openQuestions', prefix: 'Q', text: 'text', schema: QuestionSchema },
  { key: 'risks', prefix: 'R', text: 'text', schema: RiskSchema },
  { key: 'claims', prefix: 'K', text: 'text', schema: ClaimSchema },
  { key: 'stances', prefix: 'S', text: 'text', schema: StanceSchema },
] as const;
type NodeKey = typeof NODE_KINDS[number]['key'];

// ---------- 规整 ----------

const SEVERITY_ALIAS: Record<string, 'low' | 'med' | 'high' | 'critical'> = {
  low: 'low', med: 'med', medium: 'med', mid: 'med', moderate: 'med', high: 'high', critical: 'critical',
  '低': 'low', '中': 'med', '中等': 'med', '高': 'high', '严重': 'critical',
};
const STANCE_ALIAS: Record<string, 'support' | 'oppose' | 'concern' | 'conditional' | 'proposal'> = {
  support: 'support', oppose: 'oppose', concern: 'concern', conditional: 'conditional', proposal: 'proposal',
  '赞成': 'support', '支持': 'support', '反对': 'oppose', '顾虑': 'concern', '担心': 'concern', '有条件': 'conditional', '提议': 'proposal',
};
const CATEGORIES = new Set(['strategic', 'analytical', 'governance', 'operational']);

export interface RefMap { people: Record<string, string>; entities: Record<string, string> }

function normRef(v: unknown, refs: RefMap, unknown?: string[]): SkRef | null {
  if (v == null) return null;
  if (typeof v === 'string') return v.trim() ? { name: v.trim(), refId: null } : null;
  if (typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const name = String(o.name ?? '').trim();
  const rawRef = typeof o.refId === 'string' ? o.refId.trim().toUpperCase() : null;
  const known = rawRef && (refs.people[rawRef] || refs.entities[rawRef]) ? rawRef : null;
  if (rawRef && rawRef !== 'NULL' && !known && unknown) unknown.push(rawRef);
  if (!name && !known) return null;
  return { name, refId: known };
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function normTopics(v: unknown): string[] {
  const arr = Array.isArray(v) ? v : v == null ? [] : [v];
  return Array.from(new Set(arr.map((x) => str(x).toUpperCase()).filter((x) => /^T\d+$/.test(x))));
}

function normalizeItem(kind: NodeKey, it: any, refs0: RefMap, unknownRefs: string[]): Record<string, unknown> {
  const refs = refs0;
  const nr = (v: unknown) => normRef(v, refs, unknownRefs);
  const base = {
    localId: str(it?.localId ?? it?.id),
    anchorTurns: extractAnchorTurns({ anchorTurns: Array.isArray(it?.anchorTurns) ? it.anchorTurns : it?.anchorTurns != null ? [it.anchorTurns] : [] }),
    quote: it?.quote != null ? str(it.quote) : null,
    topics: normTopics(it?.topics ?? it?.topic),
  };
  const proof = mandateSchema.safeParse(it?.mandate);
  if (proof.success && (kind === 'decisions' || kind === 'commitments')) Object.assign(base, { mandate: proof.data });
  switch (kind) {
    case 'decisions': {
      const c = Number(it?.confidence);
      return { ...base, title: str(it?.title ?? it?.text), rationale: it?.rationale != null ? str(it.rationale) : null, proposer: nr(it?.proposer), confidence: Number.isFinite(c) ? Math.max(0, Math.min(1, c)) : null };
    }
    case 'commitments': {
      const due = str(it?.due);
      const cleanDue = /^\d{4}-\d{2}-\d{2}/.test(due)
        ? due.slice(0, 10)
        : due && !/^(null|none|无|待定|未定|n\/a)$/i.test(due)
          ? due.slice(0, 40)
          : null;
      return { ...base, text: str(it?.text ?? it?.what), owner: nr(it?.owner ?? it?.who), due: cleanDue };
    }
    case 'assumptions': {
      const g = str(it?.evidenceGrade).toUpperCase();
      return { ...base, text: str(it?.text), evidenceGrade: ['A', 'B', 'C', 'D'].includes(g) ? g : 'C' };
    }
    case 'openQuestions': {
      const cat = str(it?.category).toLowerCase();
      return { ...base, text: str(it?.text), category: CATEGORIES.has(cat) ? cat : 'operational', owner: nr(it?.owner) };
    }
    case 'risks': {
      const sev = SEVERITY_ALIAS[str(it?.severity).toLowerCase()] ?? SEVERITY_ALIAS[str(it?.severity)] ?? 'med';
      const about = (Array.isArray(it?.about) ? it.about : []).map((x: unknown) => nr(x)).filter(Boolean);
      return { ...base, text: str(it?.text), severity: sev, about };
    }
    case 'claims':
      return { ...base, text: str(it?.text), speaker: nr(it?.speaker) };
    case 'stances': {
      const st = str(it?.stance).toLowerCase();
      return {
        ...base,
        text: str(it?.text),
        person: nr(it?.person ?? it?.speaker),
        stance: STANCE_ALIAS[st] ?? STANCE_ALIAS[str(it?.stance)] ?? 'proposal',
        reported: it?.reported === true,
      };
    }
  }
}

export interface ParseSkeletonResult {
  ok: boolean;
  skeleton: Skeleton;
  issues: string[];
}

export function parseSkeleton(raw: string, refs: RefMap): ParseSkeletonResult {
  const issues: string[] = [];
  const j = safeJsonParse<unknown>(String(raw ?? ''), null);
  if (!j || typeof j !== 'object' || Array.isArray(j)) {
    return { ok: false, skeleton: emptySkeleton(), issues: ['输出不是 JSON 对象'] };
  }
  const obj = j as Record<string, unknown>;
  const sk = emptySkeleton();
  const agenda = Array.isArray(obj.agendaItems) ? (obj.agendaItems as Array<Record<string, unknown> | null>) : [];
  agenda.forEach((it, i) => {
    const norm = {
      localId: str(it?.localId ?? it?.id).toUpperCase() || `T${i + 1}`,
      title: str(it?.title ?? it?.text),
      anchorTurns: extractAnchorTurns({ anchorTurns: Array.isArray(it?.anchorTurns) ? it.anchorTurns : [] }),
      quote: it?.quote != null ? str(it.quote) : null,
    };
    const r = AgendaItemSchema.safeParse(norm);
    if (!r.success) {
      issues.push(`agendaItems[${i}] 丢弃：${r.error.issues.map((x) => `${x.path.join('.')} ${x.message}`).join('; ')}`);
      return;
    }
    sk.agendaItems!.push(r.data);
  });
  const agendaIds = new Set(sk.agendaItems!.map((t) => t.localId));
  for (const k of NODE_KINDS) {
    const arr = Array.isArray(obj[k.key]) ? (obj[k.key] as unknown[]) : [];
    arr.forEach((it, i) => {
      const unknownRefs: string[] = [];
      const norm = normalizeItem(k.key, it, refs, unknownRefs);
      if (!norm.localId) norm.localId = `${k.prefix}${i + 1}`;
      const r = k.schema.safeParse(norm);
      if (!r.success) {
        issues.push(`${k.key}[${i}] 丢弃：${r.error.issues.map((x) => `${x.path.join('.')} ${x.message}`).join('; ')}`);
        return;
      }
      const data = r.data as { topics?: string[] };
      const dangling = (data.topics ?? []).filter((t) => !agendaIds.has(t));
      if (dangling.length) {
        data.topics = (data.topics ?? []).filter((t) => agendaIds.has(t));
        issues.push(`${k.key}[${i}] topics ${dangling.join(',')} 不是本段议程项，已去掉`);
      }
      (sk[k.key] as unknown[]).push(data);
      for (const ref of unknownRefs) issues.push(`${k.key}[${i}] refId ${ref} 不在注册表，已置空`);
    });
  }
  const rels = Array.isArray(obj.relations) ? (obj.relations as any[]) : [];
  rels.forEach((it, i) => {
    const norm = {
      src: str(it?.src),
      dst: str(it?.dst),
      rel: str(it?.rel),
      anchorTurns: extractAnchorTurns({ anchorTurns: Array.isArray(it?.anchorTurns) ? it.anchorTurns : [] }),
      quote: it?.quote != null ? str(it.quote) : null,
    };
    const r = RelationSchema.safeParse(norm);
    if (!r.success) {
      issues.push(`relations[${i}] 丢弃（rel=${norm.rel}）：${r.error.issues.map((x) => `${x.path.join('.')} ${x.message}`).join('; ')}`);
      return;
    }
    sk.relations.push(r.data);
  });
  return { ok: true, skeleton: sk, issues };
}

// ---------- 合并 ----------

function textOf(kind: NodeKey, n: any): string {
  return kind === 'decisions' ? n.title : n.text;
}

function overlaps(a: number[], b: number[]): boolean {
  const s = new Set(a);
  return b.some((x) => s.has(x));
}

// Only an identifier present in the commitment, its quote and an original
// anchored turn can prevent deduplication of two otherwise similar tasks.
function distinctDeliveries(stage: Stage0Result, a: SkCommitment, b: SkCommitment) {
  const grounded = (c: SkCommitment) => {
    const item = numberedWork(c.text);
    if (!item || !c.quote) return;
    const quoted = numberedWork(c.quote);
    if (quoted?.unit !== item.unit || quoted.id !== item.id) return;
    if (c.anchorTurns.some((n) => stage.turns[n - 1]?.text.includes(c.quote!))) return item;
  };
  const x = grounded(a), y = grounded(b);
  return x && y && x.unit === y.unit && x.id !== y.id;
}

export function mergeSkeletons(parts: Skeleton[], stage?: Stage0Result): MergedSkeleton {
  const out: MergedSkeleton = { ...emptySkeleton(), droppedRelations: 0 };
  // (segIdx, localId) → globalId
  const idMap: Array<Map<string, string>> = parts.map(() => new Map());
  // 议程项先合并：各段对同一件事的叫法可能略有不同，按标题相似度 + 引用 turn 重叠合并
  const agenda: SkAgendaItem[] = (out.agendaItems = []);
  const topicMap: Array<Map<string, string>> = parts.map(() => new Map());
  const agendaSegs = new Map<string, Set<number>>();
  parts.forEach((p, si) => {
    for (const t of p.agendaItems ?? []) {
      // 只跨段合并：同一段里模型列出的就是不同的事
      const hit = agenda.find((m) => {
        if (agendaSegs.get(m.localId)?.has(si)) return false;
        const sim = textSimilarity(m.title, t.title);
        return (overlaps(m.anchorTurns, t.anchorTurns) && sim >= 0.3) || sim >= 0.6;
      });
      if (hit) {
        hit.anchorTurns = Array.from(new Set([...hit.anchorTurns, ...t.anchorTurns])).sort((a, b) => a - b);
        topicMap[si].set(t.localId, hit.localId);
        agendaSegs.get(hit.localId)!.add(si);
        continue;
      }
      const gid = `T${String(agenda.length + 1).padStart(2, '0')}`;
      agenda.push({ ...t, localId: gid, anchorTurns: [...t.anchorTurns] });
      topicMap[si].set(t.localId, gid);
      agendaSegs.set(gid, new Set([si]));
    }
  });
  const mapTopics = (si: number, ts: string[] | undefined) =>
    (ts ?? []).map((t) => topicMap[si].get(t)).filter((t): t is string => !!t);
  for (const k of NODE_KINDS) {
    const merged = out[k.key] as any[];
    parts.forEach((p, si) => {
      for (const n of (p[k.key] ?? []) as any[]) {
        const t = textOf(k.key, n);
        const hit = merged.find((m) => {
          const sim = textSimilarity(textOf(k.key, m), t);
          const threshold = overlaps(m.anchorTurns, n.anchorTurns) ? 0.3 : 0.85;
          if (sim < threshold) return false;
          if (stage && k.key === 'commitments' && distinctDeliveries(stage, m, n)) return false;
          return !stage || !separateOrders(stage, m, n);
        });
        if (hit) {
          hit.anchorTurns = Array.from(new Set([...hit.anchorTurns, ...n.anchorTurns])).sort((a, b) => a - b);
          // Conflicting overlapping segments cannot lend evidence to one another.
          if (hit.mandate && n.mandate && JSON.stringify(hit.mandate) !== JSON.stringify(n.mandate)) hit.mandate = null;
          hit.topics = Array.from(new Set([...(hit.topics ?? []), ...mapTopics(si, n.topics)]));
          idMap[si].set(n.localId, hit.localId);
          continue;
        }
        const gid = `${k.prefix}${String(merged.length + 1).padStart(2, '0')}`;
        merged.push({ ...n, localId: gid, anchorTurns: [...n.anchorTurns], topics: mapTopics(si, n.topics) });
        idMap[si].set(n.localId, gid);
      }
    });
  }
  // 没有任何节点挂靠的议程项丢弃（提示词已要求，代码兜底）
  const used = new Set(NODE_KINDS.flatMap((k) => ((out[k.key] ?? []) as Array<{ topics?: string[] }>).flatMap((n) => n.topics ?? [])));
  out.agendaItems = agenda.filter((t) => used.has(t.localId));
  const relKey = new Map<string, SkRelation>();
  parts.forEach((p, si) => {
    for (const r of p.relations) {
      const src = idMap[si].get(r.src) ?? null;
      const dst = /^E:\d+$/i.test(r.dst) ? r.dst.toUpperCase() : idMap[si].get(r.dst) ?? null;
      if (!src || !dst) {
        out.droppedRelations += 1;
        continue;
      }
      const key = `${src}|${dst}|${r.rel}`;
      const prev = relKey.get(key);
      if (prev) {
        prev.anchorTurns = Array.from(new Set([...prev.anchorTurns, ...r.anchorTurns])).sort((a, b) => a - b);
        continue;
      }
      const nr = { ...r, src, dst, anchorTurns: [...r.anchorTurns] };
      relKey.set(key, nr);
      out.relations.push(nr);
    }
  });
  return out;
}

// ---------- 议程项整理 ----------

/** 议程项少于这个数不整理 */
const AGENDA_CONSOLIDATE_MIN = 4;

export function countNodes(sk: Skeleton): number {
  return NODE_KINDS.reduce((s, k) => s + ((sk[k.key] ?? []) as unknown[]).length, 0);
}

/** 长段（≥2500 字）只回不到 5 个节点，视为偷懒输出 */
export function isThinOutput(nodes: number, segChars: number): boolean {
  return segChars >= 2500 && nodes < 5;
}

export function agendaDigests(sk: Skeleton, samplesPer = 4): AgendaDigest[] {
  const label: Record<NodeKey, string> = {
    decisions: '决议', commitments: '承诺', assumptions: '假设', openQuestions: '未决', risks: '风险', claims: '事实', stances: '立场',
  };
  return (sk.agendaItems ?? []).map((t) => {
    const samples: string[] = [];
    let nodeCount = 0;
    for (const k of NODE_KINDS) {
      for (const n of (sk[k.key] ?? []) as Array<{ topics?: string[] }>) {
        if (!n.topics?.includes(t.localId)) continue;
        nodeCount += 1;
        if (samples.length < samplesPer) samples.push(`${label[k.key]}：${String(textOf(k.key, n)).slice(0, 40)}`);
      }
    }
    return { id: t.localId, title: t.title, samples, nodeCount };
  });
}

/**
 * 按整理结果合并议程项（纯函数，就地修改 sk）。
 * groups 里没出现的 id 各自保留；重复出现的以第一次为准；合并后按首个引用 turn 排序重新编号。
 */
export function applyAgendaGroups(sk: Skeleton, groups: Array<{ title?: unknown; members?: unknown }>): void {
  const items = sk.agendaItems ?? [];
  const byId = new Map(items.map((t) => [t.localId, t]));
  const owner = new Map<string, number>();
  const merged: Array<{ title: string; members: SkAgendaItem[] }> = [];
  for (const g of groups) {
    const members = (Array.isArray(g?.members) ? g.members : [])
      .map((x) => str(x).toUpperCase())
      .filter((id) => byId.has(id) && !owner.has(id));
    if (!members.length) continue;
    const title = str(g?.title) || byId.get(members[0])!.title;
    for (const id of members) owner.set(id, merged.length);
    merged.push({ title: title.slice(0, 40), members: members.map((id) => byId.get(id)!) });
  }
  for (const t of items) {
    if (owner.has(t.localId)) continue;
    owner.set(t.localId, merged.length);
    merged.push({ title: t.title, members: [t] });
  }
  const built = merged.map((g) => ({
    title: g.title,
    anchorTurns: Array.from(new Set(g.members.flatMap((m) => m.anchorTurns))).sort((a, b) => a - b),
    quote: g.members.find((m) => m.quote)?.quote ?? null,
  }));
  const order = built.map((_, i) => i).sort((a, b) => (built[a].anchorTurns[0] ?? 0) - (built[b].anchorTurns[0] ?? 0));
  const newId = new Map<number, string>();
  order.forEach((gi, rank) => newId.set(gi, `T${String(rank + 1).padStart(2, '0')}`));
  sk.agendaItems = order.map((gi) => ({ localId: newId.get(gi)!, ...built[gi] }));
  const remap = (id: string) => (owner.has(id) ? newId.get(owner.get(id)!)! : null);
  for (const k of NODE_KINDS) {
    for (const n of (sk[k.key] ?? []) as Array<{ topics?: string[] }>) {
      if (!n.topics?.length) continue;
      n.topics = Array.from(new Set(n.topics.map(remap).filter((x): x is string => !!x)));
    }
  }
}

async function consolidateAgenda(
  deps: Pick<MeetingNotesDeps, 'llm'>,
  title: string,
  sk: Skeleton,
): Promise<NonNullable<Stage1Result['consolidation']>> {
  const before = sk.agendaItems?.length ?? 0;
  try {
    const raw = await deps.llm.completeWithSystem(
      buildAgendaConsolidateSystemPrompt(),
      buildAgendaConsolidateUserPrompt({ title, items: agendaDigests(sk) }),
      { temperature: 0.1, maxTokens: 2000, responseFormat: 'json' },
    );
    const j = safeJsonParse<{ groups?: unknown }>(String(raw ?? ''), {});
    if (!Array.isArray(j?.groups)) {
      return { promptVersion: AGENDA_CONSOLIDATE_PROMPT_VERSION, before, after: before, error: '输出没有 groups，保留原议程项' };
    }
    applyAgendaGroups(sk, j.groups as Array<{ title?: unknown; members?: unknown }>);
    return { promptVersion: AGENDA_CONSOLIDATE_PROMPT_VERSION, before, after: sk.agendaItems?.length ?? 0, error: null };
  } catch (e) {
    return { promptVersion: AGENDA_CONSOLIDATE_PROMPT_VERSION, before, after: before, error: `LLM 调用失败 ${(e as Error).message}` };
  }
}

// ---------- 运行 ----------

export const RATE_LIMIT_DELAY_MS = 30_000;

export function isRateLimitError(e: unknown): boolean {
  return /\b429\b|rate.?limit|速率限制/i.test(e instanceof Error ? e.message : String(e));
}

export interface Stage1Result {
  promptVersion: string;
  skeleton: MergedSkeleton;
  perSegment: Skeleton[];
  mandates: ReturnType<typeof takeMandates>;
  issues: string[];
  errors: string[];
  /** 议程项整理结果；未触发为 null */
  consolidation: { promptVersion: string; before: number; after: number; error: string | null } | null;
  stats: {
    segments: number;
    calls: number;
    failedSegments: number;
    /** 其中最后一次失败是模型调用报错（限流 / 超时等），不是输出格式坏 */
    callFailedSegments: number;
    nodes: number;
    relations: number;
    agendaItems: number;
    thinRetries: number;
    droppedItems: number;
    droppedRelations: number;
    durationMs: number;
  };
}

export async function runStage1(
  deps: Pick<MeetingNotesDeps, 'llm'>,
  args: { checkpoint?: import('./checkpoint.js').StageCheckpoint; title: string; stage0: Stage0Result; concurrency?: number; maxTokens?: number; consolidateAgenda?: boolean; thinRetry?: boolean; rateLimitDelayMs?: number },
): Promise<Stage1Result> {
  const t0 = Date.now();
  const system = buildSkeletonSystemPrompt();
  const refs: RefMap = args.stage0.refMap;
  const n = args.stage0.segments.length;
  const perSegment: Skeleton[] = new Array(n).fill(null).map(() => emptySkeleton());
  const issues: string[] = [];
  const errors: string[] = [];
  let calls = 0;
  let failed = 0;
  let callFailed = 0;
  let thinRetries = 0;

  async function runSegment(i: number): Promise<void> {
    const user = buildSkeletonUserPrompt({ title: args.title, stage0: args.stage0, segmentIndex: i });
    const cacheKey = JSON.stringify(['segment', i, system, user, args.maxTokens, args.thinRetry]);
    const prior = await args.checkpoint?.get<{skeleton: Skeleton; issues: string[]}>(cacheKey);
    if (prior) {
      perSegment[i] = prior.skeleton;
      for (const x of prior.issues) issues.push(`seg${i+1}: ${x}`);
      return;
    }
    const segChars = args.stage0.segments[i]?.text?.length ?? 0;
    let lastErr = '';
    let lastWasCall = false;
    let thin: { skeleton: Skeleton; issues: string[]; nodes: number } | null = null;
    for (const temperature of [0.1, 0.3]) {
      calls += 1;
      try {
        const raw = await deps.llm.completeWithSystem(system, user, {
          temperature,
          maxTokens: args.maxTokens ?? 12000,
          responseFormat: 'json',
        });
        const parsed = parseSkeleton(raw, refs);
        if (parsed.ok) {
          // 偶发「偷懒」输出：长段只回几个节点。第一次遇到就换温度重试，两次取节点多的那次
          const nodes = countNodes(parsed.skeleton);
          if (args.thinRetry !== false && temperature === 0.1 && isThinOutput(nodes, segChars)) {
            thin = { skeleton: parsed.skeleton, issues: parsed.issues, nodes };
            thinRetries += 1;
            continue;
          }
          const best = thin && thin.nodes > nodes ? thin : { skeleton: parsed.skeleton, issues: parsed.issues };
          await args.checkpoint?.put(cacheKey, best);
          perSegment[i] = best.skeleton;
          for (const x of best.issues) issues.push(`seg${i + 1}: ${x}`);
          return;
        }
        lastErr = `seg${i + 1}: ${parsed.issues.join('; ')}`;
        lastWasCall = false;
      } catch (e) {
        lastErr = `seg${i + 1}: LLM 调用失败 ${(e as Error).message}`;
        lastWasCall = true;
        // 限流时立刻重试也会被拒：等一会儿再试（并发跑多场会时出现过两次都 429）
        if (temperature === 0.1 && isRateLimitError(e)) await new Promise((r) => setTimeout(r, args.rateLimitDelayMs ?? RATE_LIMIT_DELAY_MS));
      }
    }
    if (thin) {
      perSegment[i] = thin.skeleton;
      for (const x of thin.issues) issues.push(`seg${i + 1}: ${x}`);
      return;
    }
    failed += 1;
    if (lastWasCall) callFailed += 1;
    errors.push(lastErr);
  }

  const conc = Math.max(1, Math.min(args.concurrency ?? 2, n || 1));
  let next = 0;
  await Promise.all(
    Array.from({ length: conc }, async () => {
      while (next < n) {
        const i = next++;
        await runSegment(i);
      }
    }),
  );

  for (const [i, part] of perSegment.entries()) {
    const seg = args.stage0.segments[i];
    for (const item of [...part.decisions, ...part.commitments]) {
      if (item.mandate && (item.mandate.turn < seg.fromTurn || item.mandate.turn > seg.toTurn ||
          Object.values(item.mandate.context ?? {}).some(p => p.turn < seg.fromTurn || p.turn > seg.toTurn) ||
          item.anchorTurns.some(n => n < seg.fromTurn || n > seg.toTurn))) delete item.mandate;
    }
  }
  const skeleton = mergeSkeletons(perSegment, args.stage0);
  const mandates = takeMandates(args.stage0, skeleton);
  for (const part of perSegment) {
    for (const item of [...part.decisions, ...part.commitments]) delete item.mandate;
  }
  let consolidation: Stage1Result['consolidation'] = null;
  if (args.consolidateAgenda !== false && (skeleton.agendaItems?.length ?? 0) >= AGENDA_CONSOLIDATE_MIN) {
    calls += 1;
    consolidation = await consolidateAgenda(deps, args.title, skeleton);
    if (consolidation.error) issues.push(`agenda-consolidate: ${consolidation.error}`);
  }
  const nodes = countNodes(skeleton);
  return {
    promptVersion: SKELETON_PROMPT_VERSION,
    skeleton,
    perSegment,
    mandates,
    issues,
    errors,
    consolidation,
    stats: {
      segments: n,
      calls,
      failedSegments: failed,
      callFailedSegments: callFailed,
      nodes,
      relations: skeleton.relations.length,
      agendaItems: skeleton.agendaItems?.length ?? 0,
      thinRetries,
      droppedItems: issues.length,
      droppedRelations: skeleton.droppedRelations,
      durationMs: Date.now() - t0,
    },
  };
}
