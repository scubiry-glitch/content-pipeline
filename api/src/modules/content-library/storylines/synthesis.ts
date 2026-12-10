// api/src/modules/content-library/storylines/synthesis.ts
// A4.2 故事线综述：目标、判断、共识/结论、关键事实、5W2H、事实核查
// 统一走 A4.1 runContentModelJob（默认关、日上限、按输入哈希缓存），文档侧优先复用预计算结果，人工确认目标永不覆盖。
import { runContentModelJob, type ModelJobInput, type ModelJobResult } from '../model/jobs.js';
import type { StorylineQueryClient } from './repository.js';
import { readStorylineGoal, upsertStorylineGoal } from './goalStore.js';
import { loadKnowledgeProjection } from '../views/projection.js';
import { sourceKey } from './aggregation.js';
import { isAssetKind } from './signals.js';

export const STORYLINE_SYNTHESIS_REVISION = 'a4.2-v1';

export interface StorylineSynthesisMember {
  id: string;
  kind: 'document' | 'meeting_question' | 'discussion' | 'meeting_signal';
  title: string;
  at: string | null;
  excerpt?: string | null;
  enrichment?: {
    fiveW2H?: Record<string, string | null | undefined> | null;
    factCheck?: { claims?: Array<{ claim?: string; text?: string; status?: string }> } | null;
    consensusMap?: {
      agreements?: Array<{ topic?: string; summary?: string } | string>;
      divergences?: Array<{ topic?: string; summary?: string } | string>;
    } | null;
    keyFacts?: string[] | null;
  } | null;
}

export interface FiveW2HSummary {
  who?: string;
  what?: string;
  when?: string;
  where?: string;
  why?: string;
  how?: string;
  howMuch?: string;
}

export interface PrecomputedEnrichmentBundle {
  reusedDocumentCount: number;
  fiveW2H: FiveW2HSummary;
  factCheck: { claims: Array<{ claim: string; status: string }> };
  consensus: { agreements: string[]; divergences: string[] };
  keyFacts: string[];
}

export interface StorylineSynthesisResult {
  lineKey: string;
  label: string;
  jobStatus: ModelJobResult['status'];
  modelCalls: number;
  source: 'model_and_precomputed' | 'precomputed_fallback';
  reusedDocumentCount: number;
  goal: string | null;
  goalPreserved: boolean;
  judgment: string;
  conclusions: string[];
  keyFacts: string[];
  fiveW2H: FiveW2HSummary;
  factCheck: { claims: Array<{ claim: string; status: string }> };
  consensus: { agreements: string[]; divergences: string[] };
}

export type SynthesisJobRunner = (
  input: ModelJobInput,
  validate?: (output: string) => void,
) => Promise<ModelJobResult>;

const FIVE_W2H_KEYS: Array<keyof FiveW2HSummary> = ['who', 'what', 'when', 'where', 'why', 'how', 'howMuch'];

function dedupeStrings(items: Iterable<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const t = raw.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

function pickLabel(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim();
  if (raw && typeof raw === 'object') {
    const obj = raw as { topic?: string; title?: string; summary?: string };
    return String(obj.topic || obj.title || obj.summary || '').trim();
  }
  return '';
}

/** 优先提取文档侧预计算的 5W2H、事实核查与共识图，零模型开销 */
export function extractPrecomputedEnrichments(
  members: readonly StorylineSynthesisMember[],
): PrecomputedEnrichmentBundle {
  const fiveW2H: FiveW2HSummary = {};
  const claims: Array<{ claim: string; status: string }> = [];
  const seenClaims = new Set<string>();
  const agreements: string[] = [];
  const divergences: string[] = [];
  const keyFacts: string[] = [];
  let reusedDocumentCount = 0;

  for (const m of members) {
    const enr = m.enrichment;
    if (!enr) continue;
    let touched = false;

    if (enr.fiveW2H && typeof enr.fiveW2H === 'object') {
      for (const k of FIVE_W2H_KEYS) {
        const v = enr.fiveW2H[k];
        if (!fiveW2H[k] && typeof v === 'string' && v.trim()) {
          fiveW2H[k] = v.trim();
          touched = true;
        }
      }
    }

    if (Array.isArray(enr.factCheck?.claims)) {
      for (const c of enr.factCheck!.claims) {
        const text = String(c?.claim || c?.text || '').trim();
        if (!text || seenClaims.has(text)) continue;
        seenClaims.add(text);
        claims.push({ claim: text, status: String(c?.status || 'pending').trim() });
        touched = true;
      }
    }

    if (Array.isArray(enr.consensusMap?.agreements)) {
      for (const a of enr.consensusMap!.agreements) {
        const s = pickLabel(a);
        if (s) {
          agreements.push(s);
          touched = true;
        }
      }
    }

    if (Array.isArray(enr.consensusMap?.divergences)) {
      for (const d of enr.consensusMap!.divergences) {
        const s = pickLabel(d);
        if (s) {
          divergences.push(s);
          touched = true;
        }
      }
    }

    if (Array.isArray(enr.keyFacts)) {
      for (const f of enr.keyFacts) {
        if (typeof f === 'string' && f.trim()) {
          keyFacts.push(f.trim());
          touched = true;
        }
      }
    }

    if (touched) reusedDocumentCount++;
  }

  return {
    reusedDocumentCount,
    fiveW2H,
    factCheck: { claims },
    consensus: {
      agreements: dedupeStrings(agreements),
      divergences: dedupeStrings(divergences),
    },
    keyFacts: dedupeStrings(keyFacts),
  };
}

function parseSynthesisJson(raw: string): {
  goal?: string;
  judgment?: string;
  conclusions?: string[];
  keyFacts?: string[];
  fiveW2H?: FiveW2HSummary;
  factCheck?: { claims?: Array<{ claim: string; status?: string }> };
} {
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object') throw new Error('Invalid synthesis JSON');
  return parsed;
}

export async function synthesizeStoryline(
  db: StorylineQueryClient,
  input: {
    workspaceId: string;
    lineKey: string;
    label: string;
    members: readonly StorylineSynthesisMember[];
  },
  deps: { runJob?: SynthesisJobRunner } = {},
): Promise<StorylineSynthesisResult> {
  const pre = extractPrecomputedEnrichments(input.members);
  let existingGoal: { goal: string; confirmed: boolean } | null = null;
  try {
    const rec = await readStorylineGoal(db, input.workspaceId, input.lineKey);
    if (rec) existingGoal = { goal: rec.goal, confirmed: rec.confirmed };
  } catch {
    /* 025 未安装时安全降级 */
  }

  const runJob: SynthesisJobRunner =
    deps.runJob ?? ((jobInput, validate) => runContentModelJob(jobInput, { validate }));

  const promptPayload = {
    lineKey: input.lineKey,
    label: input.label,
    precomputed: pre,
    members: input.members.slice(0, 20).map((m) => ({
      id: m.id,
      kind: m.kind,
      title: m.title,
      at: m.at,
      excerpt: m.excerpt?.slice(0, 400) ?? null,
    })),
  };

  const jobResult = await runJob(
    {
      workspaceId: input.workspaceId,
      job: 'summary',
      revision: STORYLINE_SYNTHESIS_REVISION,
      system:
        '你是内容知识库综述助手。基于故事线成员与已有预计算结果，返回严格 JSON：{goal, judgment, conclusions[], keyFacts[], fiveW2H, factCheck:{claims:[{claim,status}]}}。不得编造未出现的事实。',
      prompt: JSON.stringify(promptPayload),
      options: { responseFormat: 'json', temperature: 0.2, maxTokens: 1200 },
    },
    (raw) => {
      parseSynthesisJson(raw);
    },
  );

  let candidateGoal: string | null = existingGoal?.goal ?? null;
  let judgment =
    pre.consensus.divergences.length > 0
      ? `基于 ${input.members.length} 份成员证据，存在 ${pre.consensus.divergences.length} 项待解分歧（预计算降级综述）。`
      : `已聚合 ${input.members.length} 份成员证据（预计算降级综述）。`;
  let conclusions = [...pre.consensus.agreements];
  let keyFacts = [...pre.keyFacts];
  const fiveW2H: FiveW2HSummary = { ...pre.fiveW2H };
  const mergedClaims = [...pre.factCheck.claims];
  const seenClaims = new Set(mergedClaims.map((c) => c.claim));
  let source: StorylineSynthesisResult['source'] = 'precomputed_fallback';

  if (jobResult.status === 'generated' || jobResult.status === 'cached') {
    const parsed = parseSynthesisJson(jobResult.output);
    source = 'model_and_precomputed';
    if (typeof parsed.goal === 'string' && parsed.goal.trim()) {
      candidateGoal = parsed.goal.trim();
    }
    if (typeof parsed.judgment === 'string' && parsed.judgment.trim()) {
      judgment = parsed.judgment.trim();
    }
    if (Array.isArray(parsed.conclusions)) {
      conclusions = dedupeStrings([...conclusions, ...parsed.conclusions.map(String)]);
    }
    if (Array.isArray(parsed.keyFacts)) {
      keyFacts = dedupeStrings([...keyFacts, ...parsed.keyFacts.map(String)]);
    }
    if (parsed.fiveW2H && typeof parsed.fiveW2H === 'object') {
      // 文档侧预计算结果优先保留，模型仅补齐空缺维度
      for (const k of FIVE_W2H_KEYS) {
        const v = parsed.fiveW2H[k];
        if (!fiveW2H[k] && typeof v === 'string' && v.trim()) {
          fiveW2H[k] = v.trim();
        }
      }
    }
    if (Array.isArray(parsed.factCheck?.claims)) {
      for (const c of parsed.factCheck!.claims) {
        const claim = String(c?.claim || '').trim();
        if (!claim || seenClaims.has(claim)) continue;
        seenClaims.add(claim);
        mergedClaims.push({ claim, status: String(c?.status || 'pending').trim() });
      }
    }
  }

  let finalGoal = existingGoal?.goal ?? candidateGoal;
  let goalPreserved = Boolean(existingGoal?.confirmed);
  if (candidateGoal && source === 'model_and_precomputed') {
    try {
      const saved = await upsertStorylineGoal(db, input.workspaceId, input.lineKey, {
        goal: candidateGoal,
        source: 'auto',
        updatedBy: 'a4.2-synthesis',
      });
      finalGoal = saved.record.goal;
      goalPreserved = saved.preserved;
    } catch {
      /* 025 未安装时保持内存返回 */
    }
  }

  return {
    lineKey: input.lineKey,
    label: input.label,
    jobStatus: jobResult.status,
    modelCalls: jobResult.calls,
    source,
    reusedDocumentCount: pre.reusedDocumentCount,
    goal: finalGoal,
    goalPreserved,
    judgment,
    conclusions,
    keyFacts,
    fiveW2H,
    factCheck: { claims: mergedClaims },
    consensus: pre.consensus,
  };
}

/** 批量综述试跑：按 ADR-006 A4.2 验收护栏默认最多 5 条线 */
export async function runBatchStorylineSynthesis(
  db: StorylineQueryClient,
  workspaceId: string,
  lines: ReadonlyArray<{ lineKey: string; label: string; members: readonly StorylineSynthesisMember[] }>,
  opts: { maxLines?: number; runJob?: SynthesisJobRunner } = {},
) {
  const cap = Math.max(1, Math.min(20, opts.maxLines ?? 5));
  const selected = lines.slice(0, cap);
  const results: StorylineSynthesisResult[] = [];
  for (const line of selected) {
    results.push(
      await synthesizeStoryline(
        db,
        { workspaceId, lineKey: line.lineKey, label: line.label, members: line.members },
        { runJob: opts.runJob },
      ),
    );
  }
  return {
    processed: results.length,
    skipped: Math.max(0, lines.length - results.length),
    totalModelCalls: results.reduce((sum, r) => sum + r.modelCalls, 0),
    results,
  };
}

/** 从当前工作区投影读取指定故事线并执行综述 */
export async function synthesizeStorylineByKey(
  db: StorylineQueryClient,
  workspaceId: string,
  lineKey: string,
  opts: { scopeId?: string | null; runJob?: SynthesisJobRunner } = {},
): Promise<StorylineSynthesisResult | undefined> {
  const projection = await loadKnowledgeProjection(db, workspaceId, opts.scopeId ?? null);
  const line = projection.lines.find((l) => l.key === lineKey);
  if (!line) return undefined;

  const docIds = line.members.filter((m) => isAssetKind(m.kind)).map((m) => m.id);
  const enrichByAsset = new Map<string, StorylineSynthesisMember['enrichment']>();
  if (docIds.length > 0) {
    try {
      const aRes = await db.query(
        `SELECT id, COALESCE(metadata->'archive'->'enrichment', metadata->'enrichment') AS enrichment
         FROM assets WHERE workspace_id = $1 AND id = ANY($2::text[])`,
        [workspaceId, docIds],
      );
      for (const r of aRes.rows) {
        if (r.enrichment && typeof r.enrichment === 'object') {
          enrichByAsset.set(String(r.id), r.enrichment);
        }
      }
    } catch {
      /* safe fallback */
    }
  }

  const members: StorylineSynthesisMember[] = line.members.map((member) => {
    const node = projection.nodeByKey.get(sourceKey(member))!;
    return {
      id: node.id,
      kind: node.kind,
      title: node.title,
      at: node.at ?? null,
      enrichment: isAssetKind(node.kind) ? enrichByAsset.get(node.id) ?? null : null,
    };
  });

  return synthesizeStoryline(db, { workspaceId, lineKey: line.key, label: line.label, members }, { runJob: opts.runJob });
}
