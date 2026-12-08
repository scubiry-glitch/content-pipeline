// Tower · 聚合算子
// responsibility_clarity = 近 90 天活跃承诺中「具名真人（排除说话人/未知/待定/挂名占位）且有明确截止日」的比例
// 修复旧口径：原实现只要 owner_name 非空就算清晰（导致大量无截止日或「说话人4」也算清晰，虚报 96%）。
// 数据源：v_commitment_ledger（ADR-005 §5.5，migration 037）

import type { CeoEngineDeps } from '../../types.js';
import { wsFilterClause } from '../../shared/wsFilter.js';

export async function computeResponsibilityClarity(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string,
  opts: { windowDays?: number } = {},
): Promise<number> {
  const windowDays = opts.windowDays ?? 90;
  try {
    const r = await deps.db.query(
      `SELECT
          SUM(CASE
            WHEN owner_name IS NOT NULL
             AND trim(owner_name) <> ''
             AND owner_name !~ '^(说话人|Speaker|未知|匿名|待定|挂名|待确认|机主|全团队|双方)'
             AND due_at IS NOT NULL
            THEN 1 ELSE 0
          END)::int AS clear_n,
          COUNT(*)::int AS total
         FROM v_commitment_ledger
        WHERE ($1::uuid[] IS NULL OR scope_ids && $1::uuid[])
          AND state IN ('on_track','at_risk','slipped')
          AND COALESCE(due_at, created_at) >= NOW() - make_interval(days => $3::int)
          AND ${wsFilterClause(2)}`,
      [scopeId ? [scopeId] : null, workspaceId, windowDays],
    );
    const total = Number(r.rows[0]?.total ?? 0);
    const clear = Number(r.rows[0]?.clear_n ?? 0);
    if (total === 0) return 1;
    return Number((clear / total).toFixed(3));
  } catch {
    return 1;
  }
}
