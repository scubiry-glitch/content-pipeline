// CEO L4 自动刷新闭环（ADR-005 §7.3 / ADR-006 P1.5 的消费端）
//
// dirty.ts 只负责「标记过期」，此前没有任何东西去消费这些标记，房间生成项停在 5 月。
// 这里在每日派生档（scheduler 04:30）把 dirty 的生成项入队：
//   - 同一 (workspace, scope, axis) 已在 queued/running 的不重复入队；
//   - 同一生成项 minIntervalDays（默认 7）天内跑过（无论成败）不再入队 → 等效每周最多一次，失败也不会天天重试；
//   - 每次最多 maxPerTick（默认 30）条；
//   - runHandlers 里 memberHash 未变会直接跳过 LLM，所以真实模型调用 ≤ 入队数。
// 关闭：CEO_L4_AUTO_REFRESH=0。

import type { CeoEngineDeps } from '../types.js';
import { enqueueCeoRun } from '../pipelines/runQueue.js';

/** 需要人工输入或已停用自动生成的生成项：不自动入队（P2：boardroom-promises 已停用，承诺单一出处为 v_commitment_ledger）
 *  planning-daily-weekly 是按需 API 计算（planning/service.ts getPlanningBundle），没有 run handler，
 *  入队必然报 unknown axis —— dirty.ts 却会把它标记出来，这里显式豁免。 */
export const MANUAL_ONLY_AXES = ['balcony-prompt', 'boardroom-annotation', 'boardroom-promises', 'planning-daily-weekly'] as const;

export interface AutoRefreshOptions {
  minIntervalDays?: number;
  maxPerTick?: number;
  enqueue?: typeof enqueueCeoRun;
}

export interface AutoRefreshResult {
  picked: number;
  enqueued: number;
  failed: number;
  disabled: boolean;
}

export async function enqueueDirtyCeoL4(
  deps: Pick<CeoEngineDeps, 'db'>,
  opts: AutoRefreshOptions = {},
): Promise<AutoRefreshResult> {
  if ((process.env.CEO_L4_AUTO_REFRESH ?? '1').trim() === '0') {
    return { picked: 0, enqueued: 0, failed: 0, disabled: true };
  }
  const minIntervalDays = opts.minIntervalDays ?? Number(process.env.CEO_L4_MIN_INTERVAL_DAYS ?? 7);
  const maxPerTick = opts.maxPerTick ?? Number(process.env.CEO_L4_MAX_PER_TICK ?? 30);
  const enqueue = opts.enqueue ?? enqueueCeoRun;

  const res = await deps.db.query(
    `/* ceo:l4-auto-refresh-pick */
     SELECT d.workspace_id::text AS workspace_id, d.scope_id::text AS scope_id, d.axis, s.kind AS scope_kind
       FROM ceo_l4_dirty d
       LEFT JOIN mn_scopes s ON s.id = d.scope_id
      WHERE (d.cleared_at IS NULL OR d.dirty_at > d.cleared_at)
        AND d.workspace_id IS NOT NULL
        AND d.axis <> ALL($3::text[])
        AND NOT EXISTS (
          SELECT 1 FROM mn_runs r
           WHERE r.module = 'ceo' AND r.axis = d.axis
             AND r.workspace_id = d.workspace_id
             AND r.scope_id IS NOT DISTINCT FROM d.scope_id
             AND (r.state IN ('queued', 'running')
                  OR r.created_at > NOW() - make_interval(days => $1::int))
        )
      ORDER BY d.dirty_at ASC, d.axis
      LIMIT $2`,
    [minIntervalDays, maxPerTick, [...MANUAL_ONLY_AXES]],
  );

  let enqueued = 0;
  let failed = 0;
  for (const row of res.rows ?? []) {
    const r = await enqueue(deps as CeoEngineDeps, {
      axis: String(row.axis),
      workspaceId: row.workspace_id ?? null,
      scopeId: row.scope_id ?? null,
      scopeKind: row.scope_id ? (row.scope_kind ?? 'project') : 'library',
      metadata: { source: 'l4-auto-refresh' },
    });
    if (r?.ok) enqueued++;
    else failed++;
  }
  return { picked: (res.rows ?? []).length, enqueued, failed, disabled: false };
}
