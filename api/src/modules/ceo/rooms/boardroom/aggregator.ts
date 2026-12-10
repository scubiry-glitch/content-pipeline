// Boardroom · 聚合算子
// forward_pct = 预读包 toc 中 future-tagged 章节字数 / 总字数
// scopeIds 多选时取「最近更新的一份相关简报」（scope_id = ANY(...)），不是只看第一个

import type { CeoEngineDeps } from '../../types.js';
import { wsFilterClause } from '../../shared/wsFilter.js';

export async function computeForwardPct(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeIds?: string[],
): Promise<number> {
  const detail = await computeForwardPctDetail(deps, workspaceId, scopeIds);
  return detail.pct ?? 0;
}

/**
 * 与 computeForwardPct 同一条查询，但把「没有简报」与「有简报但没前瞻章节」
 * 分开返回：前者 pct = null（无基线），后者 pct = 0（真的全是回顾）。
 */
export async function computeForwardPctDetail(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeIds?: string[],
): Promise<{ hasBrief: boolean; pct: number | null; updatedAt: string | null }> {
  // 取最新 brief，看 toc jsonb 里 future_tagged 章节占比
  const r = await deps.db.query(
    `SELECT toc, page_count, updated_at
       FROM ceo_briefs
      WHERE ($1::uuid[] IS NULL OR scope_id = ANY($1::uuid[]))
        AND status IN ('draft','sent')
        AND ${wsFilterClause(2)}
      ORDER BY updated_at DESC
      LIMIT 1`,
    [scopeIds ?? null, workspaceId],
  );
  if (r.rows.length === 0) return { hasBrief: false, pct: null, updatedAt: null };
  const updatedAt = r.rows[0].updated_at ? new Date(r.rows[0].updated_at).toISOString() : null;
  const toc = r.rows[0].toc;
  if (!Array.isArray(toc) || toc.length === 0) return { hasBrief: true, pct: null, updatedAt };

  // 章节范围语义：'p.5-7' → 3 页；future_tagged 标记前瞻章节
  let totalPages = 0;
  let futurePages = 0;
  for (const sec of toc as Array<Record<string, unknown>>) {
    const pageRange = String(sec.page_range ?? sec.pages ?? '');
    const m = pageRange.match(/p\.?(\d+)-(\d+)/i);
    let pages = 1;
    if (m) pages = Math.max(1, Number(m[2]) - Number(m[1]) + 1);
    totalPages += pages;
    if (sec.future_tagged === true) futurePages += pages;
  }
  if (totalPages === 0) return { hasBrief: true, pct: null, updatedAt };
  return { hasBrief: true, pct: Number((futurePages / totalPages).toFixed(3)), updatedAt };
}
