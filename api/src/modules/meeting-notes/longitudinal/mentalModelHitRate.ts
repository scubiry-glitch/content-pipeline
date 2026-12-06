// longitudinal/mentalModelHitRate.ts — 心智模型命中率统计
//
// ADR-005 G3.5：合并到 mn_model_hitrates（window_label = 'all'，全时段）。
// mn_mental_model_hit_stats 已弃用（migration 043 只加注释、一次性拷贝旧行，不删表）；
// flag / trend_30d / hits_30d 等原列放进 mn_model_hitrates.metadata。
// 6 个月窗口（window_label = '6m'）仍由 axes/knowledge/modelHitrateComputer 写。
//
// 聚合 mn_mental_model_invocations（correctly_used）：
//   hits     = count(correctly_used = TRUE)
//   hit_rate = hits / invocations
//   flag:
//     >=80%    priority
//     <65% 且 30 天趋势下行   downweight
//     0 invocations         unused
//     其他                  neutral

import type { MeetingNotesDeps } from '../types.js';
import { hitRateFlag } from '../l3/knowledgeDerivations.js';

export const HITRATE_ALL_WINDOW = 'all';

export class MentalModelHitRate {
  constructor(private readonly deps: MeetingNotesDeps) {}

  async recomputeForScope(scopeId: string | null, runId?: string | null): Promise<{ rows: number }> {
    const scopeClause = scopeId
      ? `AND mmi.meeting_id IN (SELECT meeting_id FROM mn_scope_members WHERE scope_id = $1)`
      : '';
    const params: any[] = scopeId ? [scopeId] : [];

    const r = await this.deps.db.query(
      `SELECT
          mmi.model_name,
          COUNT(*)::int                                                AS invocations,
          COUNT(*) FILTER (WHERE mmi.correctly_used = TRUE)::int       AS hits,
          COUNT(*) FILTER (WHERE mmi.correctly_used = TRUE
                              AND mmi.created_at > NOW() - INTERVAL '30 days')::int AS hits_30d,
          COUNT(*) FILTER (WHERE mmi.created_at > NOW() - INTERVAL '30 days')::int  AS inv_30d
        FROM mn_mental_model_invocations mmi
        WHERE 1 = 1 ${scopeClause}
        GROUP BY mmi.model_name`,
      params,
    );

    let updated = 0;
    for (const row of r.rows) {
      const invocations = Number(row.invocations);
      const hits = Number(row.hits);
      const inv30 = Number(row.inv_30d) || 0;
      const hit30 = Number(row.hits_30d) || 0;
      const hitRate = invocations > 0 ? hits / invocations : 0;
      const trend30d = inv30 > 0 ? hit30 / inv30 : hitRate;

      const flag = hitRateFlag(invocations, hitRate, trend30d);

      await this.deps.db.query(
        `INSERT INTO mn_model_hitrates
           (scope_id, model_name, window_label, total_invocations, correct_count, hit_rate, metadata, computed_at)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::jsonb, NOW())
         ON CONFLICT (COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'::uuid), model_name, window_label)
         DO UPDATE SET
           total_invocations = EXCLUDED.total_invocations,
           correct_count = EXCLUDED.correct_count,
           hit_rate = EXCLUDED.hit_rate,
           metadata = mn_model_hitrates.metadata || EXCLUDED.metadata,
           computed_at = NOW()`,
        [
          scopeId ?? null,
          row.model_name,
          HITRATE_ALL_WINDOW,
          invocations,
          hits,
          Number(hitRate.toFixed(3)),
          JSON.stringify({
            flag,
            trend_30d: Number(trend30d.toFixed(4)),
            hits_30d: hit30,
            invocations_30d: inv30,
            last_updated_run_id: runId ?? null,
            source: 'longitudinal',
          }),
        ],
      );
      updated++;
    }
    return { rows: updated };
  }

  /** 旧形状（invocations / hits / hit_rate / trend_30d / flag），数据来自 mn_model_hitrates(window='all') */
  async listForScope(scopeId: string | null) {
    const r = await this.deps.db.query(
      `SELECT model_name,
              total_invocations AS invocations,
              correct_count     AS hits,
              hit_rate,
              NULLIF(metadata->>'trend_30d', '')::numeric AS trend_30d,
              COALESCE(metadata->>'flag', 'neutral')       AS flag,
              computed_at
         FROM mn_model_hitrates
        WHERE window_label = $2
          AND COALESCE(scope_id::text,'') = COALESCE($1::text,'')
        ORDER BY hit_rate DESC NULLS LAST`,
      [scopeId ?? null, HITRATE_ALL_WINDOW],
    );
    return r.rows;
  }
}
