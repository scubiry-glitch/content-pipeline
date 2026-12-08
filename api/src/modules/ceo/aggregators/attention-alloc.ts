// 派生：从 mn_scope_members + 会议时长，按周聚合项目的时间分配
//
// 写入 ceo_attention_alloc，source='aggregated'，project_id = scope（workspace 由 trg_ws_inherit 从 scope 继承）。
// 分周依据会议业务日期 v_mn_meeting.meeting_date（悉尼日历周一为周起点）；
// 原实现用 assets.created_at（入库时间），批量导入的历史会议会全部挤进导入那一周。
// 主线 / 支线 / 救火按标题关键词粗分：
//   - 「续约 / 战略 / 主线 / 主框架」→ main
//   - 「救火 / 排查 / 紧急 / 事故」→ firefighting
//   - 其他 → branch
// 会议无时长时按 60 分钟估算。不走 LLM；派生计算，可重复重跑。

import type { CeoEngineDeps } from '../types.js';
import { planningDay } from '../planning/calendar.js';

interface MeetingRow {
  id: string;
  title: string;
  duration_min: number | string | null;
  meeting_date: string | Date | null;
}

const DEFAULT_DURATION_MIN = 60;

function classify(title: string): 'main' | 'branch' | 'firefighting' {
  if (/续约|战略|主线|主框架|主方案/.test(title)) return 'main';
  if (/救火|排查|紧急|事故/.test(title)) return 'firefighting';
  return 'branch';
}

/** 悉尼日历日所在周的周一（YYYY-MM-DD） */
function weekStartOf(value: string | Date): string {
  const day = planningDay(value);
  if (!day) return '';
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export async function aggregateAttentionAlloc(
  deps: CeoEngineDeps,
  scopeId: string,
): Promise<{ inserted: number; weeks: number }> {
  const r = await deps.db.query(
    `SELECT m.id::text AS id,
            COALESCE(NULLIF(trim(m.title), ''), '未命名会议') AS title,
            CASE WHEN a.metadata->>'duration_min' ~ '^-?\\d+(\\.\\d+)?$'
                 THEN (a.metadata->>'duration_min')::numeric END AS duration_min,
            m.meeting_date
       FROM mn_scope_members sm
       JOIN v_mn_meeting m ON m.id::text = sm.meeting_id::text
       LEFT JOIN assets a ON a.id::text = m.id::text
      WHERE sm.scope_id::text = $1::text
        AND m.meeting_date > NOW() - INTERVAL '120 days'
      ORDER BY m.meeting_date DESC`,
    [scopeId],
  );

  const rows = r.rows as MeetingRow[];
  // 先删除该 scope 下 source='aggregated' 的旧行（避免重复；会议移出 scope 后也能清掉）
  await deps.db.query(
    `DELETE FROM ceo_attention_alloc WHERE scope_id = $1::uuid AND source = 'aggregated'`,
    [scopeId],
  );
  if (rows.length === 0) return { inserted: 0, weeks: 0 };

  const buckets = new Map<string, Map<string, number>>(); // week → kind → hours
  for (const m of rows) {
    if (!m.meeting_date) continue;
    const week = weekStartOf(m.meeting_date);
    if (!week) continue;
    const kind = classify(m.title);
    const minutes = m.duration_min == null ? DEFAULT_DURATION_MIN : Number(m.duration_min);
    const k = buckets.get(week) ?? new Map<string, number>();
    k.set(kind, (k.get(kind) ?? 0) + (Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_DURATION_MIN) / 60);
    buckets.set(week, k);
  }

  let inserted = 0;
  for (const [week, kinds] of buckets) {
    for (const [kind, hours] of kinds) {
      await deps.db.query(
        `INSERT INTO ceo_attention_alloc (scope_id, project_id, week_start, hours, kind, source)
         VALUES ($1::uuid, $1::uuid, $2::date, $3, $4, 'aggregated')`,
        [scopeId, week, Number(hours.toFixed(2)), kind],
      );
      inserted++;
    }
  }
  return { inserted, weeks: buckets.size };
}

/** 刷新所有近 120 天有会议的项目 scope（调度器每日调用） */
export async function refreshAttentionForActiveScopes(
  deps: CeoEngineDeps,
): Promise<{ scopes: number; inserted: number; failed: number }> {
  const s = await deps.db.query(
    `SELECT DISTINCT s.id::text AS id
       FROM mn_scopes s
       JOIN mn_scope_members sm ON sm.scope_id = s.id
       JOIN v_mn_meeting m ON m.id::text = sm.meeting_id::text
      WHERE s.kind = 'project'
        AND m.meeting_date > NOW() - INTERVAL '120 days'`,
  );
  let inserted = 0;
  let failed = 0;
  for (const row of s.rows as Array<{ id: string }>) {
    try {
      inserted += (await aggregateAttentionAlloc(deps, row.id)).inserted;
    } catch (err) {
      failed++;
      console.warn('[ceo/attention] scope 聚合失败', row.id, (err as Error)?.message ?? err);
    }
  }
  return { scopes: s.rows.length, inserted, failed };
}
