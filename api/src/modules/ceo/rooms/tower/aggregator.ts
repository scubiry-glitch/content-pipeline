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
): Promise<number | null> {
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
    // 窗口内没有活跃承诺时不给满分：没有样本 ≠ 责任都清晰
    if (total === 0) return null;
    return Number((clear / total).toFixed(3));
  } catch {
    // 查询失败同样返回 null，由调用方显示 '—'（与 computeCoordScore 一致）
    return null;
  }
}

/**
 * coord 棱镜综合分（2026-12-09 口径校准）：
 *   0.5 × 责任清晰度（具名真人且有截止日的活跃承诺占比）
 *   + 0.5 × 承诺健康度（1 − slipped 占比）
 * 修正旧口径两个问题：
 *   ① 纯清晰度会被大量历史无主/无日期承诺压成 0.03（实测），把「协调」维度钉死在零分；
 *   ② 窗口内无活跃承诺或查询失败返回 null（不再假 1.0 满分），由调用方显示 '—'。
 */
export async function computeCoordScore(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string,
  opts: { windowDays?: number } = {},
): Promise<number | null> {
  const windowDays = opts.windowDays ?? 90;
  try {
    const r = await deps.db.query(
      `SELECT
          COUNT(*)::int AS total,
          SUM(CASE
            WHEN owner_name IS NOT NULL
             AND trim(owner_name) <> ''
             AND owner_name !~ '^(说话人|Speaker|未知|匿名|待定|挂名|待确认|机主|全团队|双方)'
             AND due_at IS NOT NULL
            THEN 1 ELSE 0
          END)::int AS clear_n,
          SUM(CASE WHEN state = 'slipped' THEN 1 ELSE 0 END)::int AS slipped_n
         FROM v_commitment_ledger
        WHERE ($1::uuid[] IS NULL OR scope_ids && $1::uuid[])
          AND state IN ('on_track','at_risk','slipped')
          AND COALESCE(due_at, created_at) >= NOW() - make_interval(days => $3::int)
          AND ${wsFilterClause(2)}`,
      [scopeId ? [scopeId] : null, workspaceId, windowDays],
    );
    const total = Number(r.rows[0]?.total ?? 0);
    if (total === 0) return null;
    const clear = Number(r.rows[0]?.clear_n ?? 0);
    const slipped = Number(r.rows[0]?.slipped_n ?? 0);
    const score = 0.5 * (clear / total) + 0.5 * (1 - slipped / total);
    return Number(Math.max(0, Math.min(1, score)).toFixed(3));
  } catch {
    return null;
  }
}
