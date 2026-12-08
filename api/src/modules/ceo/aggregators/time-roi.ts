// 派生：从真实会议（v_mn_meeting）按周聚合时长，反推深度专注工时与每周 ROI
//
// weekly_roi = deep_focus_hours / target_focus_hours
//   meeting_hours = 该周会议时长之和（缺 duration_min 时按 45 分钟/场估算）
//   total_hours = 45h 标准周工时基准（超过 35h 会议时按 meeting + 10h 兜底）
//   deep_focus_hours = max(0, total - meeting * 1.15 - 5h admin)（计入 15% 上下文切换损耗）
//   target_focus_hours = 18h（与塔台精力赤字目标对齐）
//
// 写入 ceo_time_roi，metadata.source='aggregated'。
// 由 CeoScheduler 每日派生档 + POST /tower/deficit/refresh 触发。

import type { CeoEngineDeps } from '../types.js';

function weekStartOf(iso: string): string {
  const d = new Date(iso);
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() - (day - 1));
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString().slice(0, 10);
}

const TARGET_FOCUS_HOURS = 18;
const BASE_WEEK_HOURS = 45;
const ADMIN_HOURS = 5;
const DEFAULT_MEETING_MIN = 45;
const CONTEXT_SWITCH_FACTOR = 1.15;

export async function aggregateTimeRoi(
  deps: CeoEngineDeps,
  userId: string = 'system',
  workspaceId?: string | null,
): Promise<{ inserted: number; weeks: string[] }> {
  let wsId = workspaceId ?? null;
  if (!wsId) {
    const ws = await deps.db.query(`SELECT id::text AS id FROM workspaces WHERE slug = 'default' LIMIT 1`);
    wsId = ws.rows[0]?.id ?? null;
  }
  if (!wsId) return { inserted: 0, weeks: [] };

  // 优先读 v_mn_meeting.meeting_date（真实开会时间，而非文件上传 created_at）；降级回 assets
  let rows: Array<{ mtg_at: string; duration_min: string | number }> = [];
  try {
    const r = await deps.db.query(
      `SELECT m.meeting_date AS mtg_at,
              COALESCE(
                CASE WHEN a.metadata->>'duration_min' ~ '^\\d+(\\.\\d+)?$'
                     THEN (a.metadata->>'duration_min')::numeric
                     ELSE NULL END,
                $2::numeric
              )::numeric AS duration_min
         FROM v_mn_meeting m
         LEFT JOIN assets a ON a.id = m.id::text
        WHERE m.workspace_id = $1::uuid
          AND m.meeting_date IS NOT NULL
          AND m.meeting_date > NOW() - INTERVAL '90 days'
          AND m.meeting_date <= NOW() + INTERVAL '1 day'
        ORDER BY m.meeting_date DESC`,
      [wsId, DEFAULT_MEETING_MIN],
    );
    rows = r.rows as any[];
  } catch {
    const r = await deps.db.query(
      `SELECT a.created_at AS mtg_at,
              COALESCE(
                CASE WHEN a.metadata->>'duration_min' ~ '^\\d+(\\.\\d+)?$'
                     THEN (a.metadata->>'duration_min')::numeric
                     ELSE NULL END,
                $2::numeric
              )::numeric AS duration_min
         FROM assets a
        WHERE a.workspace_id = $1::uuid
          AND a.type = 'meeting_minutes'
          AND a.created_at > NOW() - INTERVAL '90 days'
        ORDER BY a.created_at DESC`,
      [wsId, DEFAULT_MEETING_MIN],
    );
    rows = r.rows as any[];
  }

  const buckets = new Map<string, { hours: number; count: number }>();
  for (const row of rows) {
    if (!row.mtg_at) continue;
    const week = weekStartOf(String(row.mtg_at));
    const hours = Math.max(0.25, Math.min(4, Number(row.duration_min) / 60));
    const prev = buckets.get(week) ?? { hours: 0, count: 0 };
    buckets.set(week, { hours: prev.hours + hours, count: prev.count + 1 });
  }

  // 仅清理本 workspace 中旧的 source='aggregated' 行，保留人工录入记录
  await deps.db.query(
    `DELETE FROM ceo_time_roi
      WHERE user_id = $1
        AND workspace_id = $2::uuid
        AND metadata->>'source' = 'aggregated'`,
    [userId, wsId],
  );

  let inserted = 0;
  const weeks: string[] = [];
  for (const [week, stat] of Array.from(buckets.entries()).sort((a, b) => b[0].localeCompare(a[0]))) {
    const meeting = Number(stat.hours.toFixed(2));
    const total = Number(Math.max(BASE_WEEK_HOURS, meeting + ADMIN_HOURS + 5).toFixed(2));
    const deepFocus = Number(Math.max(0, total - meeting * CONTEXT_SWITCH_FACTOR - ADMIN_HOURS).toFixed(2));
    const weeklyRoi = Number(Math.min(1.5, deepFocus / TARGET_FOCUS_HOURS).toFixed(3));
    await deps.db.query(
      `INSERT INTO ceo_time_roi
         (user_id, week_start, total_hours, deep_focus_hours, meeting_hours, target_focus_hours, weekly_roi, metadata, workspace_id, computed_at)
       VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8::jsonb, $9::uuid, NOW())
       ON CONFLICT (user_id, week_start) DO UPDATE
         SET total_hours = EXCLUDED.total_hours,
             deep_focus_hours = EXCLUDED.deep_focus_hours,
             meeting_hours = EXCLUDED.meeting_hours,
             target_focus_hours = EXCLUDED.target_focus_hours,
             weekly_roi = EXCLUDED.weekly_roi,
             metadata = EXCLUDED.metadata,
             workspace_id = EXCLUDED.workspace_id,
             computed_at = NOW()`,
      [
        userId,
        week,
        total,
        deepFocus,
        meeting,
        TARGET_FOCUS_HOURS,
        weeklyRoi,
        JSON.stringify({
          source: 'aggregated',
          meeting_count: stat.count,
          admin_hours: ADMIN_HOURS,
          context_switch_factor: CONTEXT_SWITCH_FACTOR,
          computed_from: 'v_mn_meeting',
        }),
        wsId,
      ],
    );
    weeks.push(week);
    inserted++;
  }
  return { inserted, weeks };
}
