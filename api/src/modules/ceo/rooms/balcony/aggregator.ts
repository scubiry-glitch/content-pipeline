// Balcony · 聚合算子
// weekly_roi = deep_focus_hours / target_focus_hours
// prism scores: 取最新 ceo_prisms 行；空则用兜底值

import type { CeoEngineDeps, PrismKind } from '../../types.js';

const FALLBACK_PRISMS: Record<PrismKind, number> = {
  direction: 0.72,
  board: 0.58,
  coord: 0.78,
  team: 0.78,
  ext: 0.6,
  self: 0.41,
};

/**
 * 本周 ROI（self 棱镜）（2026-12-09 口径校准）：
 * - 只认当前周或上一周的 ceo_time_roi（更旧的行不再冒充「本周」）；
 * - 归一化：deep_focus 达到 target 的 150% 即满分（旧口径 1.5 倍超额被 clamp 成恒 1.000 满分）；
 * - 无新鲜数据 / 无 target / 查询失败返回 null（不再返回 0.6 假温和值），由调用方显示 '—'。
 */
export async function computeWeeklyRoi(
  deps: CeoEngineDeps,
  userId?: string,
  workspaceId?: string | null,
): Promise<number | null> {
  try {
    const r = await deps.db.query(
      `SELECT deep_focus_hours, target_focus_hours, weekly_roi
         FROM ceo_time_roi
        WHERE week_start >= (DATE_TRUNC('week', NOW())::date - INTERVAL '7 days')
          AND ($1::text IS NULL OR user_id = $1)
          AND ($2::uuid IS NULL OR workspace_id = $2 OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
        ORDER BY week_start DESC
        LIMIT 1`,
      [userId ?? null, workspaceId ?? null],
    );
    const row = r.rows[0];
    if (!row) return null;
    const raw = row.weekly_roi != null
      ? Number(row.weekly_roi)
      : Number(row.target_focus_hours) > 0
        ? Number(row.deep_focus_hours) / Number(row.target_focus_hours)
        : NaN;
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return Number(Math.min(1, raw / 1.5).toFixed(3));
  } catch {
    return null;
  }
}

export async function computePrismScores(
  deps: CeoEngineDeps,
  workspaceId?: string | null,
): Promise<Record<PrismKind, number>> {
  const r = await deps.db.query(
    `SELECT alignment, board_score, coord, team, ext, self
       FROM ceo_prisms
      WHERE ($1::uuid IS NULL OR workspace_id = $1 OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
      ORDER BY computed_at DESC
      LIMIT 1`,
    [workspaceId ?? null],
  );
  if (r.rows.length === 0) return { ...FALLBACK_PRISMS };
  const row = r.rows[0];
  const clamp01 = (v: unknown, fallback: number) => {
    const n = v == null ? fallback : Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(1, Number(n.toFixed(3))));
  };
  return {
    direction: clamp01(row.alignment, FALLBACK_PRISMS.direction),
    board: clamp01(row.board_score, FALLBACK_PRISMS.board),
    coord: clamp01(row.coord, FALLBACK_PRISMS.coord),
    team: clamp01(row.team, FALLBACK_PRISMS.team),
    ext: clamp01(row.ext, FALLBACK_PRISMS.ext),
    self: clamp01(row.self, FALLBACK_PRISMS.self),
  };
}
