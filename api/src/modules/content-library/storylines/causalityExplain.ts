// storylines/causalityExplain.ts — 因果 B：LLM 机制解释 + 域级因果图（ADR-006 P5.2）
//
// - 只解释因果 A 已给出的时序边，LLM 不能新增边；返回的边 ID 不在 A 里一律丢弃。
// - memberHash = sha256(按 ID 排序的成员 id|role|at|source|decision)。同一 hash 已有缓存 → 0 次 LLM 调用。
// - 解析失败或 LLM 报错 → 返回 status='failed'（附错误），不写缓存，时序边照常可用。
// - 域级因果图只读缓存，不触发 LLM；未解释的边标记 explained=false。

import { createHash } from 'node:crypto';
import { runContentModelJob, type ModelJobResult } from '../model/jobs.js';
import type { LLMAdapter } from '../types.js';
import type { StorylineQueryClient } from './repository.js';
import { evidenceHash, loadCausalEvidence, type CausalEvidence } from './causalEvidence.js';
import { getDomainCausality, getLineCausality } from './causalityRepository.js';
import type { CausalEdge } from './causality.js';

export interface EdgeExplanation {
  from: string;
  to: string;
  mechanism: string;
  confidence: number;
}

export interface ExplainResult {
  storylineId: string;
  memberHash: string;
  status: ModelJobResult['status'] | 'no_edges';
  llmCalls: number;
  edges: Array<CausalEdge & { mechanism: string | null; confidence: number | null }>;
  error?: string;
}

export function storylineMemberHash(events: Array<{ id: string; role: string; at: string | null; sourceId: string; decisionId?: string | null }>): string {
  const canon = [...events]
    .map((e) => [e.id, e.role, e.at ?? '', e.sourceId, e.decisionId ?? ''].join('|'))
    .sort()
    .join('\n');
  return createHash('sha256').update(canon).digest('hex');
}

const SYSTEM_PROMPT = `你是严谨的业务分析师。给定一条议题故事线里按时间排列的事件，以及事件之间已确定的时间先后边，
为每条边说明"前一事件如何导致或影响后一事件"的机制。只能解释给定的边，不得新增边；证据不足时写"证据不足"并给低置信度。
只输出 JSON：{"edges":[{"from":"<事件ID>","to":"<事件ID>","mechanism":"<不超过60字>","confidence":0到1之间的小数}]}`;

export function buildExplainPrompt(
  label: string,
  events: Array<{ id: string; role: string; at: string | null; title: string | null; detail: string | null }>,
  edges: CausalEdge[],
): string {
  const lines = events.map((e) => `- [${e.id}] ${e.at ?? '无时间'} · ${e.role} · ${e.title ?? '（无标题）'}${e.detail ? ` · ${e.detail}` : ''}`);
  const es = edges.map((e) => `- ${e.from} → ${e.to}（${e.kind}，间隔 ${e.lagDays} 天）`);
  return `故事线：${label}\n\n事件：\n${lines.join('\n')}\n\n待解释的边：\n${es.join('\n')}`;
}

/** 严格解析：只保留 A 中存在的边；每条边最多一条解释；置信度夹到 [0,1]。 */
export function parseExplanations(raw: string, edges: CausalEdge[]): EdgeExplanation[] {
  const text = String(raw ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('LLM 输出不是 JSON');
  const parsed = JSON.parse(text.slice(start, end + 1));
  if (!parsed || !Array.isArray(parsed.edges)) throw new Error('LLM 输出缺少 edges 数组');
  const allowed = new Set(edges.map((e) => `${e.from}|${e.to}`));
  const out = new Map<string, EdgeExplanation>();
  for (const x of parsed.edges) {
    const key = `${x?.from}|${x?.to}`;
    if (!allowed.has(key) || out.has(key)) continue;
    const mechanism = String(x.mechanism ?? '').trim().slice(0, 200);
    if (!mechanism) continue;
    const c = Number(x.confidence);
    out.set(key, { from: String(x.from), to: String(x.to), mechanism, confidence: Number.isFinite(c) ? Math.min(1, Math.max(0, c)) : 0 });
  }
  return [...out.values()];
}

function explanationHash(line: NonNullable<Awaited<ReturnType<typeof getLineCausality>>>, context: CausalEvidence[]) {
  // Historical meeting-only explanations retain the P5.2 cache key.
  if (context.every(e => e.kind === 'meeting')) return storylineMemberHash(line.events);
  return evidenceHash(line.label, context);
}

async function readCache(db: StorylineQueryClient, workspaceId: string, storylineId: string, hash: string) {
  const r = await db.query(
    `SELECT explanations FROM content_storyline_explanations
      WHERE workspace_id = $1::uuid AND storyline_id = $2::uuid AND member_hash = $3`,
    [workspaceId, storylineId, hash],
  );
  const v = r.rows[0]?.explanations;
  return v ? ((typeof v === 'string' ? JSON.parse(v) : v) as EdgeExplanation[]) : null;
}

function attach(edges: CausalEdge[], ex: EdgeExplanation[] | null) {
  const byKey = new Map((ex ?? []).map((e) => [`${e.from}|${e.to}`, e]));
  return edges.map((e) => {
    const x = byKey.get(`${e.from}|${e.to}`);
    return { ...e, mechanism: x?.mechanism ?? null, confidence: x?.confidence ?? null };
  });
}

export async function explainLineCausality(
  db: StorylineQueryClient,
  llm: LLMAdapter,
  workspaceId: string,
  storylineId: string,
  opts: { model?: string } = {},
): Promise<ExplainResult | undefined> {
  const line = await getLineCausality(db, workspaceId, storylineId);
  if (!line) return undefined;
  const context = await loadCausalEvidence(db, workspaceId, [storylineId]);
  const memberHash = explanationHash(line, context);
  const base = { storylineId, memberHash };
  if (line.edges.length === 0) return { ...base, status: 'no_edges', llmCalls: 0, edges: [] };

  const cached = await readCache(db, workspaceId, storylineId, memberHash);
  if (cached) return { ...base, status: 'cached', llmCalls: 0, edges: attach(line.edges, cached) };

  const ctx = new Map(context.map(e => [e.id,e]));
  const prompt = buildExplainPrompt(
    line.label,
    line.steps.flatMap((s) => s.eventIds).map((id) => {
      const e = line.events.find((x) => x.id === id)!;
      const source = ctx.get(id);
      return { id, role: source && source.kind !== 'meeting' ? source.kind + ' · ' + e.role : e.role,
        at: e.at, title: source?.title ?? null, detail: source?.detail ?? null };
    }),
    line.edges,
  );
  const generation = await runContentModelJob({
    workspaceId, job: 'causality', revision: 'causality-v1:' + memberHash, system: SYSTEM_PROMPT, prompt,
    options: { model: opts.model, temperature: 0, maxTokens: 1500, responseFormat: 'json' },
  }, { provider: llm, validate: raw => { parseExplanations(raw, line.edges); } });
  if (!('output' in generation)) {
    return {
      ...base, status: generation.status, llmCalls: generation.calls, edges: attach(line.edges, null),
      ...(generation.status === 'failed' ? { error: generation.error } : {}),
    };
  }
  const explanations = parseExplanations(generation.output, line.edges);
  await db.query(
    `INSERT INTO content_storyline_explanations (workspace_id, storyline_id, member_hash, model, explanations)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5::jsonb)
     ON CONFLICT (workspace_id, storyline_id, member_hash) DO NOTHING`,
    [workspaceId, storylineId, memberHash, opts.model ?? null, JSON.stringify(explanations)],
  );
  return { ...base, status: generation.status, llmCalls: generation.calls, edges: attach(line.edges, explanations) };
}

export interface DomainCausalGraph {
  scopeId: string | null;
  shape: string;
  nodes: Array<{ id: string; label: string; order: number; edges: number; explainedEdges: number; span: { start: string; end: string } | null }>;
  edges: Array<{ from: string; to: string; type: 'handoff'; gapDays: number }>;
  pointLines: string[];
  undatedLines: string[];
}

/** 域级因果图：线是节点，链式域的交接是边；线内边的解释覆盖率来自缓存（不触发 LLM）。 */
export async function getDomainCausalGraph(
  db: StorylineQueryClient,
  workspaceId: string,
  scopeId: string | null,
  opts: { handoffToleranceDays?: number } = {},
): Promise<DomainCausalGraph> {
  const dom = await getDomainCausality(db, workspaceId, scopeId, opts);
  const nodes: DomainCausalGraph['nodes'] = [];
  const contexts = new Map<string, CausalEvidence[]>();
  for (const row of await loadCausalEvidence(db, workspaceId, dom.lines.map(l => l.id))) {
    const list = contexts.get(row.lineId) ?? [];
    list.push(row);
    contexts.set(row.lineId, list);
  }
  for (const l of dom.lines) {
    const line = await getLineCausality(db, workspaceId, l.id);
    const cached = line ? await readCache(db, workspaceId, l.id, explanationHash(line, contexts.get(l.id) ?? [])) : null;
    nodes.push({
      id: l.id, label: l.label, order: l.order, span: l.span,
      edges: line?.edges.length ?? 0,
      explainedEdges: cached ? attach(line!.edges, cached).filter((e) => e.mechanism).length : 0,
    });
  }
  return {
    scopeId,
    shape: dom.shape,
    nodes,
    edges: dom.handoffs.map((h) => ({ ...h, type: 'handoff' as const })),
    pointLines: dom.pointLines,
    undatedLines: dom.undatedLines,
  };
}
