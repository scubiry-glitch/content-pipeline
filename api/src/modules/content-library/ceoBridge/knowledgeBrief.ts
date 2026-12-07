// ceoBridge/knowledgeBrief.ts — App 2 给 CEO（App 3）的公开只读接口（ADR-006 P5.3）
//
// CEO 只通过本接口（以及 v_content_* 视图）读取 App 2，不直接查 content_* 表。三块内容：
//   1. 能力空洞（strategic gaps）：能力 × 项目矩阵里，某能力在其他项目有材料、在本项目为空；
//   2. 外部佐证（external evidence）：非会议文档（研报等）里的事实，按工作区过滤；
//   3. 专家反馈闭环（expert loop）：每位可见专家的调用与用户评分、人工反馈、内容生产质量，
//      以及其方法框架里各心智模型在本工作区的命中率（mn_model_hitrates，按 scope 所属工作区过滤）。
// 所有查询显式按 workspace_id 过滤（规则 9）。expert_invocations / expert_feedback / content_production_log
// 本身没有 workspace_id（隔离线 T2/T3），这里经专家可见性或资产归属限定范围。

import type { DatabaseAdapter } from '../types.js';
import { buildCapabilityMatrix, type CapabilityMatrix } from '../matrix/capabilityMatrix.js';

export interface StrategicGap {
  capabilityId: string;
  capabilityName: string;
  domainName: string | null;
  projectKey: string;
  projectLabel: string;
  scopeId: string | null;
  /** 该能力在其他项目里的材料数（越多越说明本项目缺得明显） */
  coverageElsewhere: number;
  coveredProjects: number;
}

/** 纯函数：从矩阵推导空洞。只报"别处有、这里没有"的格子；完全没人覆盖的能力不算空洞。 */
export function deriveStrategicGaps(matrix: CapabilityMatrix, opts: { scopeId?: string | null; limit?: number } = {}): StrategicGap[] {
  const projects = new Map(matrix.projects.map((p) => [p.key, p]));
  const out: StrategicGap[] = [];
  for (const row of matrix.rows) {
    const covered = row.cells.filter((c) => c.documentCount > 0);
    if (covered.length === 0) continue;
    for (const cell of row.cells) {
      if (cell.documentCount > 0) continue;
      const p = projects.get(cell.projectKey)!;
      if (opts.scopeId && p.scopeId !== opts.scopeId) continue;
      out.push({
        capabilityId: row.capabilityId,
        capabilityName: row.capabilityName,
        domainName: row.domainName,
        projectKey: p.key,
        projectLabel: p.label,
        scopeId: p.scopeId,
        coverageElsewhere: covered.reduce((n, c) => n + c.documentCount, 0),
        coveredProjects: covered.length,
      });
    }
  }
  out.sort((a, b) => b.coveredProjects - a.coveredProjects || b.coverageElsewhere - a.coverageElsewhere
    || (a.capabilityId + a.projectKey < b.capabilityId + b.projectKey ? -1 : 1));
  return out.slice(0, opts.limit ?? 20);
}

export async function getStrategicGaps(db: DatabaseAdapter, ws: string, opts: { scopeId?: string | null; limit?: number } = {}) {
  return deriveStrategicGaps(await buildCapabilityMatrix(db, ws), opts);
}

export interface ExternalEvidence {
  factId: string;
  assetId: string;
  assetTitle: string | null;
  signalTier: string | null;
  statement: string;
  confidence: number | null;
}

/** 非会议文档里的事实（研报等外部材料）。按 signal_tier、置信度排序。 */
export async function getExternalEvidence(
  db: DatabaseAdapter,
  ws: string,
  opts: { terms?: string[]; limit?: number } = {},
): Promise<ExternalEvidence[]> {
  const terms = (opts.terms ?? []).map((t) => t.trim()).filter(Boolean).slice(0, 5);
  const patterns = terms.map((t) => `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  const r = await db.query(
    `SELECT f.id::text AS fact_id, f.asset_id, a.title, a.signal_tier,
            concat_ws(' · ', f.subject, f.predicate, f.object) AS statement, f.confidence
       FROM content_facts f
       JOIN assets a ON a.id = f.asset_id
      WHERE a.workspace_id = $1::uuid
        AND a.is_deleted IS NOT TRUE
        AND f.is_current IS NOT FALSE
        AND NOT EXISTS (SELECT 1 FROM v_mn_meeting v WHERE v.id::text = a.id)
        AND (cardinality($2::text[]) = 0 OR concat_ws(' ', f.subject, f.predicate, f.object) ILIKE ANY($2::text[]))
      ORDER BY CASE a.signal_tier WHEN 'high' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END,
               f.confidence DESC NULLS LAST, f.id
      LIMIT $3`,
    [ws, patterns, Math.min(Math.max(opts.limit ?? 10, 1), 50)],
  );
  return r.rows.map((x: any) => ({
    factId: x.fact_id,
    assetId: String(x.asset_id),
    assetTitle: x.title ?? null,
    signalTier: x.signal_tier ?? null,
    statement: String(x.statement ?? ''),
    confidence: x.confidence == null ? null : Number(x.confidence),
  }));
}

export interface ExpertLoopRow {
  expertId: string;
  name: string;
  invocations: number;
  avgUserRating: number | null;
  feedbackCount: number;
  avgHumanScore: number | null;
  productions: number;
  avgOutputQuality: number | null;
  models: Array<{ model: string; hitRate: number; invocations: number }>;
  /** 加权心智模型命中率（按调用次数加权） */
  modelHitRate: number | null;
}

/** 心智模型名的基础名："瓶颈分析（bottleneck analysis）" / "二阶效应 · Second-order thinking" → 前半段 */
export function baseModelName(name: string): string {
  return String(name ?? '').split(/[（(·]/)[0].trim();
}

export async function getExpertFeedbackLoop(db: DatabaseAdapter, ws: string, opts: { limit?: number } = {}): Promise<ExpertLoopRow[]> {
  const experts = await db.query(
    `SELECT p.expert_id, p.name, COALESCE(p.method->'frameworks', '[]'::jsonb)::text AS frameworks,
            (SELECT count(*) FROM expert_invocations i WHERE i.expert_id = p.expert_id)::int AS invocations,
            (SELECT avg(i.user_rating) FROM expert_invocations i WHERE i.expert_id = p.expert_id AND i.user_rating IS NOT NULL) AS avg_rating,
            (SELECT count(*) FROM expert_feedback f WHERE f.expert_id = p.expert_id)::int AS feedback_count,
            (SELECT avg(f.human_score) FROM expert_feedback f WHERE f.expert_id = p.expert_id) AS avg_human,
            (SELECT count(*) FROM content_production_log l
              WHERE p.expert_id = ANY(l.expert_ids)
                AND EXISTS (SELECT 1 FROM assets a WHERE a.id = ANY(l.asset_ids) AND a.workspace_id = $1::uuid))::int AS productions,
            (SELECT avg(l.output_quality_score) FROM content_production_log l
              WHERE p.expert_id = ANY(l.expert_ids)
                AND EXISTS (SELECT 1 FROM assets a WHERE a.id = ANY(l.asset_ids) AND a.workspace_id = $1::uuid)) AS avg_quality
       FROM expert_profiles p
      WHERE p.is_active IS NOT FALSE
        AND (p.workspace_id = $1::uuid OR p.workspace_id IN (SELECT id FROM _shared_workspace_ids))`,
    [ws],
  );
  const hits = await db.query(
    `SELECT h.model_name, sum(h.total_invocations)::int AS invocations, sum(h.correct_count)::int AS correct
       FROM mn_model_hitrates h
       JOIN mn_scopes s ON s.id = h.scope_id
      WHERE s.workspace_id = $1::uuid
      GROUP BY h.model_name`,
    [ws],
  );
  const byBase = new Map<string, { invocations: number; correct: number; label: string }>();
  for (const h of hits.rows) {
    const base = baseModelName(h.model_name);
    if (!base) continue;
    const cur = byBase.get(base) ?? { invocations: 0, correct: 0, label: base };
    cur.invocations += Number(h.invocations) || 0;
    cur.correct += Number(h.correct) || 0;
    byBase.set(base, cur);
  }

  const num = (v: unknown) => (v == null ? null : Math.round(Number(v) * 1000) / 1000);
  const rows: ExpertLoopRow[] = experts.rows.map((e: any) => {
    const frameworks = String(e.frameworks ?? '');
    const models = [...byBase.values()]
      .filter((m) => m.invocations > 0 && frameworks.includes(m.label))
      .map((m) => ({ model: m.label, invocations: m.invocations, hitRate: Math.round((m.correct / m.invocations) * 1000) / 1000 }))
      .sort((a, b) => b.invocations - a.invocations || (a.model < b.model ? -1 : 1));
    const inv = models.reduce((n, m) => n + m.invocations, 0);
    return {
      expertId: String(e.expert_id),
      name: String(e.name),
      invocations: Number(e.invocations) || 0,
      avgUserRating: num(e.avg_rating),
      feedbackCount: Number(e.feedback_count) || 0,
      avgHumanScore: num(e.avg_human),
      productions: Number(e.productions) || 0,
      avgOutputQuality: num(e.avg_quality),
      models,
      modelHitRate: inv ? Math.round((models.reduce((n, m) => n + m.hitRate * m.invocations, 0) / inv) * 1000) / 1000 : null,
    };
  });
  const activity = (r: ExpertLoopRow) => r.invocations + r.feedbackCount + r.productions + r.models.length;
  return rows
    .filter((r) => activity(r) > 0)
    .sort((a, b) => activity(b) - activity(a) || (a.expertId < b.expertId ? -1 : 1))
    .slice(0, opts.limit ?? 20);
}

export interface CeoKnowledgeBrief {
  gaps: StrategicGap[];
  evidence: ExternalEvidence[];
  expertLoop: ExpertLoopRow[];
}

/** CEO 用的一站式只读简报。任何一块失败都降级为空数组，不影响 CEO 主流程。 */
export async function getCeoKnowledgeBrief(
  db: DatabaseAdapter,
  ws: string,
  opts: { scopeId?: string | null; terms?: string[] } = {},
): Promise<CeoKnowledgeBrief> {
  const safe = async <T>(f: () => Promise<T[]>): Promise<T[]> => {
    try { return await f(); } catch { return []; }
  };
  return {
    gaps: await safe(() => getStrategicGaps(db, ws, { scopeId: opts.scopeId, limit: 10 })),
    evidence: await safe(() => getExternalEvidence(db, ws, { terms: opts.terms, limit: 10 })),
    expertLoop: await safe(() => getExpertFeedbackLoop(db, ws, { limit: 10 })),
  };
}
