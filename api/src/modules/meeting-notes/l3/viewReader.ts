// api/src/modules/meeting-notes/l3/viewReader.ts
// App 1 统一 L3 视图读接口，返回 { items, meta: ViewMeta }（ADR-006 P1.4）

import type { DatabaseAdapter } from '../types.js';
import { buildViewMeta, type ViewMeta, type ViewMetaRowLike } from '../../../kernel/contracts/index.js';

export type L3ViewName =
  | 'v_commitment_ledger'
  | 'v_decision_lineage'
  | 'v_assumption_status'
  | 'v_question_ledger'
  | 'v_risk_heat'
  | 'v_judgment_reuse'
  | 'v_person_reliability'
  | 'v_entity_dossier';

const VIEWS_WITH_SCOPE_IDS = new Set<L3ViewName>([
  'v_commitment_ledger',
  'v_decision_lineage',
  'v_assumption_status',
  'v_question_ledger',
  'v_risk_heat',
  'v_judgment_reuse',
]);

export interface ReadL3ViewParams {
  workspaceId: string | null;
  scopeId?: string | null;
  limit?: number;
  quoteHitRate?: number | null;
}

export interface ReadL3ViewResult<T = Record<string, unknown>> {
  items: T[];
  meta: ViewMeta;
}

/**
 * 读取指定 L3 视图并附带标准化 ViewMeta 降级契约。
 * 显式按 workspace_id（及可选 scope_id）过滤。
 */
export async function readL3View<T extends ViewMetaRowLike = Record<string, unknown>>(
  db: DatabaseAdapter,
  view: L3ViewName,
  params: ReadL3ViewParams,
): Promise<ReadL3ViewResult<T>> {
  const limit = Math.min(Math.max(1, Math.floor(params.limit ?? 100)), 500);
  const clauses: string[] = [];
  const bind: unknown[] = [];

  if (params.workspaceId) {
    bind.push(params.workspaceId);
    clauses.push(`workspace_id = $${bind.length}::uuid`);
  }
  if (params.scopeId && VIEWS_WITH_SCOPE_IDS.has(view)) {
    bind.push([params.scopeId]);
    clauses.push(`scope_ids && $${bind.length}::uuid[]`);
  }

  bind.push(limit);
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const sql = `SELECT * FROM ${view} ${where} LIMIT $${bind.length}`;

  try {
    const res = await db.query(sql, bind);
    const items = (res.rows ?? []) as T[];
    const meta = buildViewMeta(items, {
      ...(params.quoteHitRate !== undefined ? { quoteHitRate: params.quoteHitRate } : {}),
    });
    return { items, meta };
  } catch {
    return {
      items: [],
      meta: buildViewMeta([], { forceDegraded: true }),
    };
  }
}
