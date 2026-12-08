// runs/staged/stage1.ts — Stage 1 骨架抽取（ADR-005 §6 Stage 1 / G1.3）
//
// - 每个 Stage 0 分段调用一次 LLM（解析失败或调用报错时重试 1 次）
// - 解析：safeJsonParse + 逐条规整 + zod 校验；坏条目丢弃并记 issue，不让整段失败
// - 长会议：各段结果由代码按 anchorTurns 重叠 + 文本相似度合并去重，localId 重编为全局 D01/C01…，
//   关系重映射到全局 id；指向不存在节点的关系丢弃

import { z } from 'zod';
import type { MeetingNotesDeps } from '../../types.js';
import { safeJsonParse } from '../../axes/_shared.js';
import { extractAnchorTurns, textSimilarity } from '../nodeIdentity.js';
import type { Stage0Result } from './stage0.js';
import {
  SKELETON_PROMPT_VERSION,
  SKELETON_L1_RELS,
  buildSkeletonSystemPrompt,
  buildSkeletonUserPrompt,
} from './prompts/skeleton.js';

// ---------- schema ----------

const RefSchema = z.object({ name: z.string(), refId: z.string().nullable() });
const Base = { localId: z.string().min(1), anchorTurns: z.array(z.number().int().nonnegative()).min(1), quote: z.string().nullable().optional() };

const DecisionSchema = z.object({ ...Base, title: z.string().min(1), rationale: z.string().nullable().optional(), proposer: RefSchema.nullable().optional(), confidence: z.number().min(0).max(1).nullable().optional() });
const CommitmentSchema = z.object({ ...Base, text: z.string().min(1), owner: RefSchema.nullable(), due: z.string().nullable().optional() });
const AssumptionSchema = z.object({ ...Base, text: z.string().min(1), evidenceGrade: z.enum(['A', 'B', 'C', 'D']) });
const QuestionSchema = z.object({ ...Base, text: z.string().min(1), category: z.enum(['strategic', 'analytical', 'governance', 'operational']), owner: RefSchema.nullable().optional() });
const RiskSchema = z.object({ ...Base, text: z.string().min(1), severity: z.enum(['low', 'med', 'high', 'critical']), about: z.array(RefSchema) });
const ClaimSchema = z.object({ ...Base, text: z.string().min(1), speaker: RefSchema.nullable().optional() });
const RelationSchema = z.object({ src: z.string().min(1), dst: z.string().min(1), rel: z.enum(SKELETON_L1_RELS), anchorTurns: z.array(z.number().int().nonnegative()).min(1), quote: z.string().nullable().optional() });

export type SkRef = z.infer<typeof RefSchema>;
export type SkDecision = z.infer<typeof DecisionSchema>;
export type SkCommitment = z.infer<typeof CommitmentSchema>;
export type SkAssumption = z.infer<typeof AssumptionSchema>;
export type SkQuestion = z.infer<typeof QuestionSchema>;
export type SkRisk = z.infer<typeof RiskSchema>;
export type SkClaim = z.infer<typeof ClaimSchema>;
export type SkRelation = z.infer<typeof RelationSchema>;

export interface Skeleton {
  decisions: SkDecision[];
  commitments: SkCommitment[];
  assumptions: SkAssumption[];
  openQuestions: SkQuestion[];
  risks: SkRisk[];
  claims: SkClaim[];
  relations: SkRelation[];
}

export interface MergedSkeleton extends Skeleton {
  droppedRelations: number;
}

export function emptySkeleton(): Skeleton {
  return { decisions: [], commitments: [], assumptions: [], openQuestions: [], risks: [], claims: [], relations: [] };
}

const NODE_KINDS = [
  { key: 'decisions', prefix: 'D', text: 'title', schema: DecisionSchema },
  { key: 'commitments', prefix: 'C', text: 'text', schema: CommitmentSchema },
  { key: 'assumptions', prefix: 'A', text: 'text', schema: AssumptionSchema },
  { key: 'openQuestions', prefix: 'Q', text: 'text', schema: QuestionSchema },
  { key: 'risks', prefix: 'R', text: 'text', schema: RiskSchema },
  { key: 'claims', prefix: 'K', text: 'text', schema: ClaimSchema },
] as const;
type NodeKey = typeof NODE_KINDS[number]['key'];

// ---------- 规整 ----------

const SEVERITY_ALIAS: Record<string, 'low' | 'med' | 'high' | 'critical'> = {
  low: 'low', med: 'med', medium: 'med', mid: 'med', moderate: 'med', high: 'high', critical: 'critical',
  '低': 'low', '中': 'med', '中等': 'med', '高': 'high', '严重': 'critical',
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

function normalizeItem(kind: NodeKey, it: any, refs0: RefMap, unknownRefs: string[]): Record<string, unknown> {
  const refs = refs0;
  const nr = (v: unknown) => normRef(v, refs, unknownRefs);
  const base = {
    localId: str(it?.localId ?? it?.id),
    anchorTurns: extractAnchorTurns({ anchorTurns: Array.isArray(it?.anchorTurns) ? it.anchorTurns : it?.anchorTurns != null ? [it.anchorTurns] : [] }),
    quote: it?.quote != null ? str(it.quote) : null,
  };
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
      (sk[k.key] as unknown[]).push(r.data);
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

export function mergeSkeletons(parts: Skeleton[]): MergedSkeleton {
  const out: MergedSkeleton = { ...emptySkeleton(), droppedRelations: 0 };
  // (segIdx, localId) → globalId
  const idMap: Array<Map<string, string>> = parts.map(() => new Map());
  for (const k of NODE_KINDS) {
    const merged = out[k.key] as any[];
    parts.forEach((p, si) => {
      for (const n of p[k.key] as any[]) {
        const t = textOf(k.key, n);
        const hit = merged.find((m) => {
          const sim = textSimilarity(textOf(k.key, m), t);
          return (overlaps(m.anchorTurns, n.anchorTurns) && sim >= 0.3) || sim >= 0.85;
        });
        if (hit) {
          hit.anchorTurns = Array.from(new Set([...hit.anchorTurns, ...n.anchorTurns])).sort((a, b) => a - b);
          idMap[si].set(n.localId, hit.localId);
          continue;
        }
        const gid = `${k.prefix}${String(merged.length + 1).padStart(2, '0')}`;
        merged.push({ ...n, localId: gid, anchorTurns: [...n.anchorTurns] });
        idMap[si].set(n.localId, gid);
      }
    });
  }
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

// ---------- 运行 ----------

export interface Stage1Result {
  promptVersion: string;
  skeleton: MergedSkeleton;
  perSegment: Skeleton[];
  issues: string[];
  errors: string[];
  stats: {
    segments: number;
    calls: number;
    failedSegments: number;
    nodes: number;
    relations: number;
    droppedItems: number;
    droppedRelations: number;
    durationMs: number;
  };
}

export async function runStage1(
  deps: Pick<MeetingNotesDeps, 'llm'>,
  args: { title: string; stage0: Stage0Result; concurrency?: number; maxTokens?: number },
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

  async function runSegment(i: number): Promise<void> {
    const user = buildSkeletonUserPrompt({ title: args.title, stage0: args.stage0, segmentIndex: i });
    let lastErr = '';
    for (const temperature of [0.1, 0.3]) {
      calls += 1;
      try {
        const raw = await deps.llm.completeWithSystem(system, user, {
          temperature,
          maxTokens: args.maxTokens ?? 6000,
          responseFormat: 'json',
        });
        const parsed = parseSkeleton(raw, refs);
        if (parsed.ok) {
          perSegment[i] = parsed.skeleton;
          for (const x of parsed.issues) issues.push(`seg${i + 1}: ${x}`);
          return;
        }
        lastErr = `seg${i + 1}: ${parsed.issues.join('; ')}`;
      } catch (e) {
        lastErr = `seg${i + 1}: LLM 调用失败 ${(e as Error).message}`;
      }
    }
    failed += 1;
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

  const skeleton = mergeSkeletons(perSegment);
  const nodes = NODE_KINDS.reduce((s, k) => s + (skeleton[k.key] as unknown[]).length, 0);
  return {
    promptVersion: SKELETON_PROMPT_VERSION,
    skeleton,
    perSegment,
    issues,
    errors,
    stats: {
      segments: n,
      calls,
      failedSegments: failed,
      nodes,
      relations: skeleton.relations.length,
      droppedItems: issues.length,
      droppedRelations: skeleton.droppedRelations,
      durationMs: Date.now() - t0,
    },
  };
}
