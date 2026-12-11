// Situation · 聚合算子
// coverage = 已覆盖 stakeholder kind / 5 (customer/regulator/investor/press/partner)

import type { CeoEngineDeps } from '../../types.js';
import { wsFilterClause } from '../../shared/wsFilter.js';
import { listDerivedExternalStakeholders } from '../../../content-library/index.js';

export const REQUIRED_KINDS = ['customer', 'regulator', 'investor', 'press', 'partner'] as const;
const KIND_LABELS: Record<string, string> = {
  customer: '客户',
  regulator: '监管',
  investor: 'LP/投资人',
  press: '媒体',
  partner: '同行',
};

export async function computeCoverage(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string,
): Promise<{ covered: number; total: number; missing: string[] }> {
  const present = new Set<string>();
  let hasDerived = false;
  try {
    const derived = await listDerivedExternalStakeholders(deps.db as any, workspaceId, { scopeId, limit: 30 });
    for (const d of derived) present.add(d.kind);
    hasDerived = derived.length > 0;
  } catch { /* mock db 或视图不可用时退回 ceo_stakeholders */ }

  // 合并手工维护的利益相关方（有推导数据时仅合并近 90 天活跃/新建的记录，与 listStakeholders 保持一致）
  try {
    const recentClause = hasDerived
      ? `AND (created_at > NOW() - INTERVAL '90 days' OR last_signal_at > NOW() - INTERVAL '90 days')`
      : '';
    const r = await deps.db.query(
      `SELECT DISTINCT kind
         FROM ceo_stakeholders
        WHERE ($1::uuid IS NULL OR scope_id = $1::uuid)
          ${recentClause}
          AND ${wsFilterClause(2)}`,
      [scopeId ?? null, workspaceId],
    );
    for (const row of r.rows) present.add(row.kind);
  } catch { /* ignore */ }

  const missing = REQUIRED_KINDS.filter((k) => !present.has(k)).map((k) => KIND_LABELS[k] ?? k);
  return {
    covered: REQUIRED_KINDS.length - missing.length,
    total: REQUIRED_KINDS.length,
    missing,
  };
}

/** 信号 horizon 切片 — 7d/30d/90d 数量 */
export async function computeHorizon(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string,
): Promise<{ near_7d: number; mid_30d: number; far_90d: number }> {
  const result = { near_7d: 0, mid_30d: 0, far_90d: 0 };
  try {
    const r = await deps.db.query(
      `SELECT
         SUM(CASE WHEN captured_at > NOW() - INTERVAL '7 days' THEN 1 ELSE 0 END)::int AS near_7d,
         SUM(CASE WHEN captured_at > NOW() - INTERVAL '30 days' THEN 1 ELSE 0 END)::int AS mid_30d,
         SUM(CASE WHEN captured_at > NOW() - INTERVAL '90 days' THEN 1 ELSE 0 END)::int AS far_90d
       FROM ceo_external_signals s
       LEFT JOIN ceo_stakeholders h ON h.id = s.stakeholder_id
       WHERE ($1::uuid IS NULL OR h.scope_id = $1::uuid)
         AND ${wsFilterClause(2, 's.workspace_id')}`,
      [scopeId ?? null, workspaceId],
    );
    const row = r.rows[0];
    if (row) {
      result.near_7d = Number(row.near_7d ?? 0);
      result.mid_30d = Number(row.mid_30d ?? 0);
      result.far_90d = Number(row.far_90d ?? 0);
    }
  } catch { /* ignore */ }
  return result;
}

