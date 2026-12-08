// War Room · 聚合算子
// formation_health (Edmondson 心理安全分代理) = build_conflict / total_conflict
// 数据源：v_judgment_reuse (kind) + mn_tensions (显性分歧) + mn_silence_signals (state)；不可用时返回中性值

import type { CeoEngineDeps } from '../../types.js';
import { wsFilterClause } from '../../shared/wsFilter.js';

export interface ConflictKinds {
  build: number;
  destructive: number;
  silent: number;
  total: number;
}

export async function classifyConflicts(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string,
): Promise<ConflictKinds> {
  let build = 0;
  let destructive = 0;
  let silent = 0;
  const scopeIds = scopeId ? [scopeId] : null;
  // 1) 判断标签（v_judgment_reuse.kind = domain；ADR-005 §5.5）
  try {
    const r = await deps.db.query(
      `SELECT
          SUM(CASE WHEN kind IN ('disagreement','build') THEN 1 ELSE 0 END)::int AS build,
          SUM(CASE WHEN kind IN ('emotional','dismissive','off_topic') THEN 1 ELSE 0 END)::int AS destructive
         FROM v_judgment_reuse
        WHERE ($1::uuid[] IS NULL OR scope_ids && $1::uuid[])
          AND created_at > NOW() - INTERVAL '30 days'
          AND ${wsFilterClause(2)}`,
      [scopeIds, workspaceId],
    );
    build = Number(r.rows[0]?.build ?? 0);
    destructive = Number(r.rows[0]?.destructive ?? 0);
  } catch {
    // 视图不可用 — 跳过
  }

  // 2) 会议里被明确说出来的分歧（mn_tensions）按烈度分流：
  //    intensity >= 0.8 计为高烈度/破坏性张力（destructive），< 0.8 计为建设性交锋（build）。
  //    judgments.domain 基本不含 build/emotional 标签，按烈度分流才能给出真实的破坏性信号读数。
  try {
    const r = await deps.db.query(
      `SELECT
          SUM(CASE WHEN COALESCE(t.intensity, 0.5) >= 0.8 THEN 1 ELSE 0 END)::int AS high_intensity,
          SUM(CASE WHEN COALESCE(t.intensity, 0.5) < 0.8 THEN 1 ELSE 0 END)::int AS constructive
         FROM mn_tensions t
        WHERE ($1::uuid[] IS NULL OR t.scope_id = ANY($1::uuid[]) OR EXISTS (
                SELECT 1 FROM mn_scope_members sm
                 WHERE sm.meeting_id::text = t.meeting_id AND sm.scope_id = ANY($1::uuid[])))
          AND t.computed_at > NOW() - INTERVAL '30 days'
          AND ${wsFilterClause(2, 't.workspace_id')}`,
      [scopeIds, workspaceId],
    );
    build += Number(r.rows[0]?.constructive ?? 0);
    destructive += Number(r.rows[0]?.high_intensity ?? 0);
  } catch {
    // mn_tensions 不可用 — 跳过
  }

  // 3) 异常沉默：mn_silence_signals 没有 scope_id / created_at，scope 经会议归属，时间用 computed_at
  try {
    const r = await deps.db.query(
      `SELECT COUNT(*)::int AS n
         FROM mn_silence_signals s
        WHERE ($1::uuid[] IS NULL OR EXISTS (
                SELECT 1 FROM mn_scope_members sm
                 WHERE sm.meeting_id = s.meeting_id AND sm.scope_id = ANY($1::uuid[])))
          AND s.state = 'abnormal_silence'
          AND s.computed_at > NOW() - INTERVAL '30 days'
          AND ${wsFilterClause(2, 's.workspace_id')}`,
      [scopeIds, workspaceId],
    );
    silent = Number(r.rows[0]?.n ?? 0);
  } catch {
    // mn_silence_signals 不存在 — 跳过
  }

  return { build, destructive, silent, total: build + destructive + silent };
}

export async function computeFormationHealth(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string,
): Promise<number> {
  const k = await classifyConflicts(deps, workspaceId, scopeId);
  if (k.total === 0) return 0.72; // 默认中性偏健康
  return Number((k.build / k.total).toFixed(3));
}
