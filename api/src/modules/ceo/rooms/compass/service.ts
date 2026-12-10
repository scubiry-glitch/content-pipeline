// Compass · 方向房间 service
// 三表 CRUD 读取 + 聚合 dashboard + alignment_score 重算

import type { CeoEngineDeps } from '../../types.js';
import { computeAlignmentScore } from './aggregator.js';
import { wsFilterClause } from '../../shared/wsFilter.js';
import { planningPeriod } from '../../planning/calendar.js';
import {
  classifyMeetingAgainstLines,
  refreshAttentionForActiveScopes,
  type ActiveStrategicLineRef,
} from '../../aggregators/attention-alloc.js';
import { enqueueCeoRun } from '../../pipelines/runQueue.js';

interface StrategicLineRow {
  id: string;
  scope_id: string | null;
  name: string;
  kind: 'main' | 'branch' | 'drift';
  alignment_score: number | null;
  status: string;
  description: string | null;
  editable: boolean;
}

export async function listStrategicLines(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  filter: { scopeId?: string; kind?: string },
): Promise<{ items: StrategicLineRow[] }> {
  const where: string[] = [];
  const params: any[] = [];
  if (filter.scopeId) {
    params.push(filter.scopeId);
    where.push(`scope_id = $${params.length}`);
  }
  if (filter.kind) {
    params.push(filter.kind);
    where.push(`kind = $${params.length}`);
  }
  params.push(workspaceId);
  where.push(wsFilterClause(params.length));
  const sql = `SELECT id::text, scope_id::text, name, kind, alignment_score, status, description,
                      COALESCE(workspace_id = $${params.length}::uuid, false) AS editable
                 FROM ceo_strategic_lines
                WHERE ${where.join(' AND ')}
                ORDER BY kind, name`;
  const r = await deps.db.query(sql, params);
  return { items: r.rows };
}

export async function listStrategicEchos(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  filter: { lineId?: string; lineIds?: string[] },
): Promise<{ items: any[] }> {
  const ids = [...new Set([...(filter.lineIds ?? []), ...(filter.lineId ? [filter.lineId] : [])])].filter(Boolean);
  if (ids.length === 0) {
    return { items: [] };
  }
  const r = await deps.db.query(
    `SELECT id::text, line_id::text, hypothesis_text, fact_text, fate,
            evidence_run_ids, source_meeting_id::text, updated_at
       FROM ceo_strategic_echos
      WHERE line_id::text = ANY($1::text[])
        AND ${wsFilterClause(2)}
      ORDER BY updated_at DESC`,
    [ids, workspaceId],
  );
  return { items: r.rows };
}

export async function getAttentionAlloc(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  filter: { scopeId?: string; weekStart?: string },
): Promise<{ weekStart: string | null; items: any[]; total: number }> {
  const where: string[] = [];
  const params: any[] = [];
  if (filter.scopeId) {
    params.push(filter.scopeId);
    where.push(`scope_id = $${params.length}`);
  }
  if (filter.weekStart) {
    params.push(filter.weekStart);
    where.push(`week_start = $${params.length}`);
  } else {
    // 默认本周一
    where.push(`week_start = (DATE_TRUNC('week', NOW())::date)`);
  }
  params.push(workspaceId);
  where.push(wsFilterClause(params.length));
  const sql = `SELECT id::text, week_start, project_id::text, hours, kind
                 FROM ceo_attention_alloc
                WHERE ${where.join(' AND ')}
                ORDER BY hours DESC`;
  const r = await deps.db.query(sql, params);
  const total = r.rows.reduce((acc, row) => acc + Number(row.hours), 0);
  return {
    weekStart: filter.weekStart ?? (r.rows[0]?.week_start ?? null),
    items: r.rows,
    total,
  };
}

/** Compass dashboard: 聚合战略线 + 漂移 + 时间分配 + alignment_score */
export async function getCompassDashboard(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string,
): Promise<{
  question: string;
  metric: { label: string; value: string; delta: string };
  lines: { main: number; branch: number; drift: number };
  attention: { main: number; branch: number; firefighting: number; total: number };
  driftAlerts: Array<{ name: string; delta: string; text: string; severity: 'danger' | 'warn' | 'info' }>;
  alignmentScore: number;
}> {
  const lineCounts = await deps.db.query(
    `SELECT kind, COUNT(*)::int AS n
       FROM ceo_strategic_lines
      WHERE ($1::uuid IS NULL OR scope_id = $1::uuid)
        AND status = 'active'
        AND ${wsFilterClause(2)}
      GROUP BY kind`,
    [scopeId ?? null, workspaceId],
  );
  const counts: Record<string, number> = { main: 0, branch: 0, drift: 0 };
  for (const r of lineCounts.rows) counts[r.kind] = r.n;

  const att = await deps.db.query(
    `SELECT kind, COALESCE(SUM(hours), 0)::numeric AS h
       FROM ceo_attention_alloc
      WHERE ($1::uuid IS NULL OR scope_id = $1::uuid)
        AND week_start = (DATE_TRUNC('week', NOW())::date)
        AND ${wsFilterClause(2)}
      GROUP BY kind`,
    [scopeId ?? null, workspaceId],
  );
  const attention = { main: 0, branch: 0, firefighting: 0, total: 0 };
  for (const r of att.rows) {
    const k = r.kind as keyof typeof attention;
    if (k in attention) attention[k] = Number(r.h);
  }
  attention.total = attention.main + attention.branch + attention.firefighting;

  const driftRows = await deps.db.query(
    `SELECT name, alignment_score
       FROM ceo_strategic_lines
      WHERE kind = 'drift'
        AND ($1::uuid IS NULL OR scope_id = $1::uuid)
        AND status = 'active'
        AND GREATEST(established_at, updated_at) >= NOW() - INTERVAL '28 days'
        AND ${wsFilterClause(2)}
      ORDER BY alignment_score ASC NULLS FIRST
      LIMIT 5`,
    [scopeId ?? null, workspaceId],
  );
  const driftAlerts = driftRows.rows.map((r) => {
    const score = r.alignment_score == null ? null : Number(r.alignment_score);
    let severity: 'danger' | 'warn' | 'info' = 'info';
    if (score == null) severity = 'info';
    else if (score < 0.35) severity = 'danger';
    else if (score < 0.55) severity = 'warn';
    return {
      name: r.name,
      delta: score == null ? '⊘' : `${(score * 100).toFixed(0)}%`,
      text: '偏离主线',
      severity,
    };
  });

  const alignmentScore = await computeAlignmentScore(deps, workspaceId, scopeId ? [scopeId] : undefined);

  // 上周 alignment 对比 — 用于 metric.delta
  let deltaLabel = '本周';
  try {
    const r = await deps.db.query(
      `SELECT alignment FROM ceo_prisms
        WHERE ($1::uuid IS NULL OR scope_id = $1::uuid)
          AND week_start = (DATE_TRUNC('week', NOW())::date - INTERVAL '7 days')::date
          AND ${wsFilterClause(2)}
        ORDER BY computed_at DESC LIMIT 1`,
      [scopeId ?? null, workspaceId],
    );
    const prev = r.rows[0]?.alignment;
    if (prev != null) {
      const d = alignmentScore - Number(prev);
      if (Math.abs(d) >= 0.005) deltaLabel = `${d > 0 ? '+' : ''}${d.toFixed(2)}`;
      else deltaLabel = '→';
    }
  } catch {
    /* 无历史 — 保持 '本周' */
  }

  return {
    question: '我把时间花在战略主线上了吗?',
    metric: {
      label: '战略对齐度',
      value: alignmentScore.toFixed(2),
      delta: deltaLabel,
    },
    lines: counts as { main: number; branch: number; drift: number },
    attention,
    driftAlerts,
    alignmentScore,
  };
}

export async function recomputeAlignment(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string,
): Promise<{ scopeId: string | null; alignmentScore: number }> {
  const score = await computeAlignmentScore(deps, workspaceId, scopeId ? [scopeId] : undefined);
  return { scopeId: scopeId ?? null, alignmentScore: score };
}

// ─── 新增 5 个 endpoint (R3 / samples-s 对齐) ───────────────────────

/**
 * GET /compass/astrolabe — 战略星盘
 * 北极星居中 (alignment 当前) + 6 颗轨道恒星 (战略线)。
 * 同 kind 星均分扇区，按建立时间排序确定角度位置。
 */
export async function getAstrolabe(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string,
): Promise<{
  polaris: { label: string; alignment: number; cx: number; cy: number; r: number };
  stars: Array<{
    id: string;
    name: string;
    kind: 'main' | 'branch' | 'drift';
    alignment_score: number | null;
    cx: number;
    cy: number;
    r: number;
    orbit: string;
    fate_summary: string;
    scope_id: string | null;
  }>;
}> {
  const alignment = await computeAlignmentScore(deps, workspaceId, scopeId ? [scopeId] : undefined);
  const r = await deps.db.query(
    `SELECT id::text, name, kind, alignment_score, scope_id::text, status, established_at
       FROM ceo_strategic_lines
      WHERE ($1::uuid IS NULL OR scope_id = $1::uuid)
        AND status = 'active'
        AND ${wsFilterClause(2)}
      ORDER BY kind, established_at`,
    [scopeId ?? null, workspaceId],
  );

  const CENTER = { cx: 300, cy: 200 };
  const ORBIT_RADIUS: Record<string, number> = { main: 90, branch: 165, drift: 230 };
  const ORBIT_LABEL: Record<string, string> = { main: '中环', branch: '中外环', drift: '外环' };
  const STAR_R: Record<string, number> = { main: 22, branch: 18, drift: 14 };

  // 按 kind 分组、组内按 established_at 顺序均分 90° 扇区
  const grouped = new Map<string, Array<{ row: any; idx: number; total: number }>>();
  for (const kind of ['main', 'branch', 'drift']) {
    const sub = r.rows.filter((x) => x.kind === kind);
    grouped.set(
      kind,
      sub.map((row, idx) => ({ row, idx, total: sub.length })),
    );
  }

  const stars: Array<any> = [];
  for (const kind of ['main', 'branch', 'drift'] as const) {
    const group = grouped.get(kind) ?? [];
    const radius = ORBIT_RADIUS[kind];
    for (const { row, idx, total } of group) {
      // 同 kind 内均分 [-π/2, +π/2] 扇区，main 偏上、branch 偏下、drift 顶部
      const range = Math.PI * 0.5;
      const offset =
        kind === 'main' ? -range / 2 : kind === 'branch' ? Math.PI - range / 2 : -Math.PI / 2 - range / 2;
      const theta = total > 1 ? offset + (idx / (total - 1)) * range : offset;
      const cx = Number((CENTER.cx + radius * Math.cos(theta)).toFixed(0));
      const cy = Number((CENTER.cy + radius * Math.sin(theta)).toFixed(0));
      const score = row.alignment_score == null ? null : Number(row.alignment_score);
      let fateIcon = '✅';
      if (kind === 'drift') fateIcon = '🔴';
      else if (score != null && score < 0.65) fateIcon = '⚠';
      stars.push({
        id: String(row.id),
        name: String(row.name),
        kind,
        alignment_score: score,
        cx,
        cy,
        r: STAR_R[kind],
        orbit: ORBIT_LABEL[kind],
        fate_summary: `${fateIcon} ${kind === 'main' ? '主线在轨' : kind === 'branch' ? '支线观察' : '漂移'}`,
        scope_id: row.scope_id ?? null,
      });
    }
  }

  return {
    polaris: {
      label: '北极星',
      alignment: Number(alignment.toFixed(2)),
      cx: CENTER.cx,
      cy: CENTER.cy,
      r: 32,
    },
    stars,
  };
}

/**
 * GET /compass/time-pie — 时间饼
 * 四段 (main / branch / firefighting / unmapped 未归入主线) + 上周对比。
 * 若本周尚无会议工时（如周初），自动回退展示最近 7 天实测数据，避免空饼图。
 */
export async function getTimePie(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeIds?: string[],
  opts: { nowIso?: string } = {},
): Promise<{
  weekStart: string;
  windowLabel: '本周' | '近 7 天';
  meetingCount: number;
  totalHours: number;
  segments: Array<{ kind: string; label: string; hours: number; pct: number; color: string }>;
  verdict: string;
  trend: { mainPct_lastWeek: number | null; firefightPct_lastWeek: number | null };
}> {
  const nowIso = opts.nowIso ?? new Date().toISOString();
  const { weekStart: weekStartStr } = planningPeriod(nowIso);

  const buckets = { main: 0, branch: 0, firefighting: 0, unmapped: 0 };
  let windowLabel: '本周' | '近 7 天' = '本周';
  let meetingCount = 0;

  // 1. 直接基于会议实测记录 + 活跃战略线分类（支持「未归入主线」一块，且本周为空时回退近 7 天）
  try {
    const linesRes = await deps.db.query(
      `SELECT id::text, scope_id::text, name, kind
         FROM ceo_strategic_lines
        WHERE status = 'active'
          AND ($1::uuid[] IS NULL OR scope_id = ANY($1::uuid[]))
          AND ${wsFilterClause(2)}`,
      [scopeIds ?? null, workspaceId],
    );
    const activeLines = (linesRes.rows ?? []) as ActiveStrategicLineRef[];

    const fetchMeetingsSince = async (sinceExpr: string, params: any[]) => {
      const r = await deps.db.query(
        `SELECT m.id::text AS id,
                COALESCE(NULLIF(trim(m.title), ''), '未命名会议') AS title,
                CASE WHEN a.metadata->>'duration_min' ~ '^-?\\d+(\\.\\d+)?$'
                     THEN (a.metadata->>'duration_min')::numeric END AS duration_min,
                COALESCE(array_agg(DISTINCT sm.scope_id::text) FILTER (WHERE sm.scope_id IS NOT NULL), '{}') AS scope_ids,
                COALESCE(array_agg(DISTINCT s.name) FILTER (WHERE s.name IS NOT NULL), '{}') AS scope_names
           FROM v_mn_meeting m
           LEFT JOIN assets a ON a.id::text = m.id::text
           LEFT JOIN mn_scope_members sm ON sm.meeting_id::text = m.id::text
           LEFT JOIN mn_scopes s ON s.id = sm.scope_id
          WHERE ${sinceExpr}
            AND m.meeting_date <= $1::timestamptz
            AND ${wsFilterClause(2, 'm.workspace_id')}
            AND ($3::uuid[] IS NULL OR EXISTS (
              SELECT 1 FROM mn_scope_members sm2 WHERE sm2.meeting_id::text = m.id::text AND sm2.scope_id = ANY($3::uuid[])
            ))
          GROUP BY m.id, m.title, a.metadata`,
        params,
      );
      return r.rows;
    };

    // 先查本周（悉尼日历周一 00:00 起）；若本周为 0 场，自动回退最近 7 天
    let mRows = await fetchMeetingsSince(`(m.meeting_date AT TIME ZONE 'Australia/Sydney')::date >= $4::date`, [
      nowIso,
      workspaceId,
      scopeIds ?? null,
      weekStartStr,
    ]);
    // 严格按悉尼日历过滤本周；若本周为 0 场，自动回退最近 7 天
    if (mRows.length === 0) {
      windowLabel = '近 7 天';
      mRows = await fetchMeetingsSince(`m.meeting_date > $1::timestamptz - INTERVAL '7 days'`, [
        nowIso,
        workspaceId,
        scopeIds ?? null,
      ]);
    }

    meetingCount = mRows.length;
    for (const row of mRows) {
      const minutes = row.duration_min == null ? 60 : Number(row.duration_min);
      const hours = Number.isFinite(minutes) && minutes > 0 ? minutes / 60 : 1;
      const kind = classifyMeetingAgainstLines(
        {
          title: String(row.title ?? ''),
          scopeIds: Array.isArray(row.scope_ids) ? row.scope_ids : [],
          scopeNames: Array.isArray(row.scope_names) ? row.scope_names : [],
        },
        activeLines,
      );
      buckets[kind] = Number((buckets[kind] + hours).toFixed(2));
    }
  } catch {
    /* 若视图不可用，走下方 ceo_attention_alloc 回退 */
  }

  // 2. 若会议查询为空，回退到 ceo_attention_alloc 本周（再空则最近一周）
  let totalHours = Number((buckets.main + buckets.branch + buckets.firefighting + buckets.unmapped).toFixed(2));
  if (totalHours === 0) {
    const cur = await deps.db.query(
      `SELECT kind, COALESCE(SUM(hours), 0)::numeric AS h
         FROM ceo_attention_alloc
        WHERE ($1::uuid[] IS NULL OR scope_id = ANY($1::uuid[]))
          AND week_start = $3::date
          AND ${wsFilterClause(2)}
        GROUP BY kind`,
      [scopeIds ?? null, workspaceId, weekStartStr],
    );
    for (const row of cur.rows) {
      if (row.kind in buckets) (buckets as any)[row.kind] = Number(row.h);
    }
    totalHours = Number((buckets.main + buckets.branch + buckets.firefighting + buckets.unmapped).toFixed(2));
    if (totalHours === 0) {
      const recent = await deps.db.query(
        `SELECT kind, COALESCE(SUM(hours), 0)::numeric AS h
           FROM ceo_attention_alloc
          WHERE ($1::uuid[] IS NULL OR scope_id = ANY($1::uuid[]))
            AND week_start >= ($3::date - INTERVAL '7 days')
            AND ${wsFilterClause(2)}
          GROUP BY kind`,
        [scopeIds ?? null, workspaceId, weekStartStr],
      );
      for (const row of recent.rows) {
        if (row.kind in buckets) (buckets as any)[row.kind] = Number(row.h);
      }
      totalHours = Number((buckets.main + buckets.branch + buckets.firefighting + buckets.unmapped).toFixed(2));
      if (totalHours > 0) windowLabel = '近 7 天';
    }
  }

  const pct = (h: number) => (totalHours > 0 ? Number((h / totalHours).toFixed(2)) : 0);

  const segments = [
    { kind: 'main', label: '战略主线', hours: buckets.main, pct: pct(buckets.main), color: '#3E6E8C' },
    { kind: 'branch', label: '支线', hours: buckets.branch, pct: pct(buckets.branch), color: '#B89348' },
    { kind: 'firefighting', label: '救火', hours: buckets.firefighting, pct: pct(buckets.firefighting), color: '#B05A4A' },
    { kind: 'unmapped', label: '未归入主线', hours: buckets.unmapped, pct: pct(buckets.unmapped), color: '#9A9285' },
  ];

  // 上周对比
  let mainPct_lastWeek: number | null = null;
  let firefightPct_lastWeek: number | null = null;
  try {
    const prev = await deps.db.query(
      `SELECT kind, COALESCE(SUM(hours), 0)::numeric AS h
         FROM ceo_attention_alloc
        WHERE ($1::uuid[] IS NULL OR scope_id = ANY($1::uuid[]))
          AND week_start = ($3::date - INTERVAL '7 days')::date
          AND ${wsFilterClause(2)}
        GROUP BY kind`,
      [scopeIds ?? null, workspaceId, weekStartStr],
    );
    const pb = { main: 0, branch: 0, firefighting: 0 };
    for (const row of prev.rows) if (row.kind in pb) (pb as any)[row.kind] = Number(row.h);
    const ptotal = pb.main + pb.branch + pb.firefighting;
    if (ptotal > 0) {
      mainPct_lastWeek = Number((pb.main / ptotal).toFixed(2));
      firefightPct_lastWeek = Number((pb.firefighting / ptotal).toFixed(2));
    }
  } catch {
    /* ignore */
  }

  const mainPct = pct(buckets.main);
  const firePct = pct(buckets.firefighting);
  const unmappedPct = pct(buckets.unmapped);
  let verdict = `${windowLabel} ${Math.round(mainPct * 100)}% 主线 (目标 50–60%)`;
  if (unmappedPct > 0) verdict += ` · ${Math.round(unmappedPct * 100)}% 未归入主线`;
  verdict += ` · ${Math.round(firePct * 100)}% 救火`;
  if (firePct >= 0.2) verdict += ' · 警告突破 20%';
  else if (unmappedPct >= 0.4) verdict += ' · 大量会议不在主线清单内，建议维护主线';
  else if (firefightPct_lastWeek != null && firePct - firefightPct_lastWeek >= 0.05) verdict += ' · 救火占比上升';

  return {
    weekStart: weekStartStr,
    windowLabel,
    meetingCount,
    totalHours,
    segments,
    verdict,
    trend: { mainPct_lastWeek, firefightPct_lastWeek },
  };
}

/**
 * GET /compass/drift-radar — 漂移雷达
 * 仅主列表展示近 4 周更新过的 active drift 战略线；更早的漂移条目单独放进 historicalItems（带明确日期），不冒充"本周漂移"。
 */
export async function getDriftRadar(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string,
  opts: { recentDays?: number; nowIso?: string } = {},
): Promise<{
  items: Array<{
    id: string;
    name: string;
    drift_pct: number;
    weeks_off_ic: number;
    text: string;
    severity: 'danger' | 'warn' | 'info';
    trend: 'up' | 'flat' | 'down';
    delta: string;
    updatedAt: string | null;
    isRecent: boolean;
  }>;
  historicalItems: Array<{
    id: string;
    name: string;
    drift_pct: number;
    weeks_off_ic: number;
    text: string;
    severity: 'danger' | 'warn' | 'info';
    updatedAt: string | null;
  }>;
  attention_eaten: Record<string, number>;
}> {
  const recentDays = opts.recentDays ?? 28;
  const nowMs = new Date(opts.nowIso ?? new Date().toISOString()).getTime();
  const cutoffMs = nowMs - recentDays * 86_400_000;

  const r = await deps.db.query(
    `SELECT id::text, name, alignment_score, description,
            established_at, updated_at,
            GREATEST(established_at, updated_at) AS last_active_at,
            GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - established_at)) / 604800))::int AS weeks
       FROM ceo_strategic_lines
      WHERE kind = 'drift'
        AND status = 'active'
        AND ($1::uuid IS NULL OR scope_id = $1::uuid)
        AND ${wsFilterClause(2)}
      ORDER BY GREATEST(established_at, updated_at) DESC, alignment_score ASC NULLS FIRST
      LIMIT 20`,
    [scopeId ?? null, workspaceId],
  );

  const recent: Array<any> = [];
  const historical: Array<any> = [];

  for (const row of r.rows) {
    const score = row.alignment_score == null ? 0 : Number(row.alignment_score);
    let severity: 'danger' | 'warn' | 'info' = 'info';
    if (score < 0.35) severity = 'danger';
    else if (score < 0.55) severity = 'warn';
    const lastActive = row.last_active_at ?? row.updated_at ?? row.established_at ?? null;
    const lastActiveMs = lastActive ? new Date(lastActive).getTime() : 0;
    const updatedAt = lastActive ? new Date(lastActive).toISOString().slice(0, 10) : null;
    const isRecent = Number.isFinite(lastActiveMs) && lastActiveMs >= cutoffMs;

    const item = {
      id: String(row.id ?? ''),
      name: String(row.name),
      drift_pct: Number(score.toFixed(2)),
      weeks_off_ic: Number(row.weeks ?? 0),
      text: row.description ?? '偏离主线',
      severity,
      trend: 'up' as const,
      delta: `${Math.round(score * 100)}%`,
      updatedAt,
      isRecent,
    };
    if (isRecent) {
      if (recent.length < 8) recent.push(item);
    } else {
      historical.push({
        id: item.id,
        name: item.name,
        drift_pct: item.drift_pct,
        weeks_off_ic: item.weeks_off_ic,
        text: item.text,
        severity: item.severity,
        updatedAt: item.updatedAt,
      });
    }
  }

  // attention_eaten = 救火条目按战略线归因 (从 metadata 取，兜底空)
  const attention_eaten: Record<string, number> = {};
  try {
    const a = await deps.db.query(
      `SELECT s.name, COALESCE(SUM(aa.hours), 0)::numeric AS h
         FROM ceo_attention_alloc aa
         LEFT JOIN ceo_strategic_lines s ON s.scope_id = aa.scope_id
        WHERE aa.kind = 'firefighting'
          AND s.kind = 'drift'
          AND aa.week_start = (DATE_TRUNC('week', NOW())::date)
          AND ${wsFilterClause(1, 'aa.workspace_id')}
          AND ${wsFilterClause(1, 's.workspace_id')}
        GROUP BY s.name`,
      [workspaceId],
    );
    for (const row of a.rows) if (row.name) attention_eaten[String(row.name)] = Number(row.h);
  } catch {
    /* ignore */
  }

  return { items: recent, historicalItems: historical, attention_eaten };
}

/**
 * GET /compass/one-pager — 拉 ceo_briefs 最新一份 + 字段重整
 */
export async function getOnePager(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeIds?: string[],
): Promise<{
  id: string;
  scope_id: string | null;
  weekStart: string | null;
  title: string;
  subtitle: string;
  metrics: {
    alignmentScore: number;
    alignmentDelta: string | null;
    mainSharePct: number;
    firefightSharePct: number;
    firefightDeltaPct: string | null;
    warningThresholdPct: number;
  };
  body_md: string | null;
  sources_footer: string;
  exportable: boolean;
  generated_at: string | null;
  version: number;
} | null> {
  const r = await deps.db.query(
    `SELECT id::text, scope_id::text, board_session, version, toc, body_md,
            page_count, status, generated_at, updated_at
       FROM ceo_briefs
      WHERE ($1::uuid[] IS NULL OR scope_id = ANY($1::uuid[]))
        AND status IN ('sent','draft')
        AND ${wsFilterClause(2)}
      ORDER BY status = 'sent' DESC, version DESC, updated_at DESC
      LIMIT 1`,
    [scopeIds ?? null, workspaceId],
  );
  const row = r.rows[0];
  if (!row) return null;

  const alignmentScore = await computeAlignmentScore(deps, workspaceId, scopeIds);
  const pie = await getTimePie(deps, workspaceId, scopeIds);
  const mainSeg = pie.segments.find((s) => s.kind === 'main');
  const fireSeg = pie.segments.find((s) => s.kind === 'firefighting');
  const mainSharePct = mainSeg?.pct ?? 0;
  const firefightSharePct = fireSeg?.pct ?? 0;

  let alignmentDelta: string | null = null;
  let firefightDeltaPct: string | null = null;
  try {
    const prev = await deps.db.query(
      `SELECT alignment FROM ceo_prisms
        WHERE ($1::uuid IS NULL OR scope_id = $1::uuid)
          AND week_start = (DATE_TRUNC('week', NOW())::date - INTERVAL '7 days')::date
          AND ${wsFilterClause(2)}
        ORDER BY computed_at DESC LIMIT 1`,
      [scopeIds ?? null, workspaceId],
    );
    const p = prev.rows[0]?.alignment;
    if (p != null) {
      const d = alignmentScore - Number(p);
      alignmentDelta = `${d > 0 ? '+' : ''}${d.toFixed(2)}`;
    }
  } catch { /* ignore */ }
  if (pie.trend.firefightPct_lastWeek != null) {
    const d = firefightSharePct - pie.trend.firefightPct_lastWeek;
    firefightDeltaPct = `${d > 0 ? '+' : ''}${(d * 100).toFixed(0)}%`;
  }

  // 数据源 footer
  const meetingCount = await countRecentMeetings(deps, workspaceId);

  return {
    id: row.id,
    scope_id: row.scope_id,
    weekStart: row.generated_at ? String(row.generated_at).slice(0, 10) : null,
    title: `${row.board_session ?? '本周战略快照'} · 一页纸 · v${row.version}`,
    subtitle: `${(row.generated_at ?? row.updated_at)?.toString().slice(0, 10) ?? ''} · 自动汇编自 ${meetingCount} 场会议`,
    metrics: {
      alignmentScore: Number(alignmentScore.toFixed(2)),
      alignmentDelta,
      mainSharePct,
      firefightSharePct,
      firefightDeltaPct,
      warningThresholdPct: 0.2,
    },
    body_md: row.body_md ?? null,
    sources_footer: `SOURCES · ${meetingCount} meetings · ${Number(row.page_count ?? 0)} readings`,
    exportable: true,
    generated_at: row.generated_at ? String(row.generated_at) : null,
    version: Number(row.version ?? 1),
  };
}

/**
 * GET /compass/archives?tab=main|drift
 * Tab1 = 全部 strategic_lines + related_count；Tab2 = 漂移事件时间线 (来源 ceo_strategic_echos refute)
 */
export async function getArchives(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  tab: 'main' | 'drift',
  scopeIds?: string[],
): Promise<{ items: any[] }> {
  if (tab === 'drift') {
    const r = await deps.db.query(
      `SELECT e.id::text, e.fact_text AS name, e.fate, e.updated_at,
              l.name AS line_name, l.kind, l.alignment_score
         FROM ceo_strategic_echos e
         LEFT JOIN ceo_strategic_lines l ON l.id = e.line_id
        WHERE e.fate = 'refute'
          AND ($1::uuid[] IS NULL OR l.scope_id = ANY($1::uuid[]))
          AND ${wsFilterClause(2, 'e.workspace_id')}
          AND ${wsFilterClause(2, 'l.workspace_id')}
        ORDER BY e.updated_at DESC
        LIMIT 30`,
      [scopeIds ?? null, workspaceId],
    );
    return {
      items: r.rows.map((row) => ({
        date: row.updated_at ? String(row.updated_at).slice(0, 10) : null,
        name: row.name,
        line_name: row.line_name,
        status: '已记录 · 反方回响',
        severity: row.alignment_score != null && Number(row.alignment_score) < 0.35 ? 'crimson' : 'gold',
      })),
    };
  }

  const r = await deps.db.query(
    `SELECT id::text, name, kind, alignment_score, status, description,
            established_at::text AS established_at
       FROM ceo_strategic_lines
      WHERE ($1::uuid[] IS NULL OR scope_id = ANY($1::uuid[]))
        AND ${wsFilterClause(2)}
      ORDER BY kind, established_at`,
    [scopeIds ?? null, workspaceId],
  );
  return {
    items: r.rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      kind: String(row.kind),
      established_at: row.established_at ? row.established_at.slice(0, 10) : null,
      alignment_score: row.alignment_score == null ? null : Number(row.alignment_score),
      status: String(row.status),
      brief: row.description ?? '',
      related_count: 0,
    })),
  };
}

// ─── 写入与主线维护端点 (改完自动触发会议重新归类) ──────────

const STRATEGIC_KINDS = ['main', 'branch', 'drift'];
const STRATEGIC_STATUSES = ['active', 'paused', 'retired'];

/** 主线变更后自动重算注意力分配 + 入队言行对账重新归类会议 */
export async function triggerMainlineReclassification(
  deps: CeoEngineDeps,
  workspaceId: string | null,
): Promise<{ attentionRefreshed: boolean; sayDoRunId: string | null }> {
  let attentionRefreshed = false;
  let sayDoRunId: string | null = null;
  try {
    await refreshAttentionForActiveScopes(deps, workspaceId);
    attentionRefreshed = true;
  } catch {
    /* 非致命：保持主线写入成功 */
  }
  if (workspaceId) {
    try {
      const enq = await enqueueCeoRun(deps, {
        axis: 'compass-say-do',
        workspaceId,
        scopeKind: 'library',
        metadata: { source: 'mainline-maintenance', force: true },
      });
      sayDoRunId = enq.runId ?? null;
    } catch {
      /* 非致命 */
    }
  }
  return { attentionRefreshed, sayDoRunId };
}

export async function createStrategicLine(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  body: {
    name?: string;
    kind?: string;
    description?: string | null;
    scopeId?: string | null;
    alignmentScore?: number | null;
    status?: string;
    metadata?: Record<string, any>;
    skipReclassify?: boolean;
    requestId?: string;
  },
): Promise<{ ok: boolean; id?: string; sayDoRunId?: string | null; error?: string }> {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) return { ok: false, error: '请输入战略线名称。' };
  if (body.requestId != null && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.requestId)) {
    return { ok: false, error: '添加请求无效，请刷新后重试。' };
  }
  if (!body.kind || !STRATEGIC_KINDS.includes(body.kind)) {
    return { ok: false, error: 'kind must be main|branch|drift' };
  }
  if (body.status && !STRATEGIC_STATUSES.includes(body.status)) {
    return { ok: false, error: 'status must be active|paused|retired' };
  }
  // 写入必须有归属 ws — admin/api-key (workspaceId=null) 写入路径不允许 (会触发 NOT NULL)
  if (!workspaceId) return { ok: false, error: '请先选择工作区，再维护战略线。' };
  const score = body.alignmentScore != null ? Math.max(0, Math.min(1, body.alignmentScore)) : null;
  const r = await deps.db.query(
    `INSERT INTO ceo_strategic_lines
       (scope_id, name, kind, alignment_score, status, description, metadata, workspace_id, id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::uuid, gen_random_uuid()))
     ON CONFLICT (id) DO NOTHING
     RETURNING id::text`,
    [
      body.scopeId ?? null,
      name,
      body.kind,
      score,
      body.status ?? 'active',
      body.description ?? null,
      body.metadata ?? {},
      workspaceId,
      body.requestId ?? null,
    ],
  );
  if (!r.rows.length) {
    const existing = await deps.db.query(
      'SELECT id::text FROM ceo_strategic_lines WHERE id = $1::uuid AND workspace_id = $2::uuid AND name = $3 AND kind = $4',
      [body.requestId, workspaceId, name, body.kind],
    );
    return existing.rows.length ? { ok: true, id: existing.rows[0].id } : { ok: false, error: '添加请求已过期，请刷新后重试。' };
  }
  let sayDoRunId: string | null = null;
  if (!body.skipReclassify) {
    const re = await triggerMainlineReclassification(deps, workspaceId);
    sayDoRunId = re.sayDoRunId;
  }
  return { ok: true, id: r.rows[0].id, sayDoRunId };
}

/** 一键将言行对账发现的未归属热点升为战略主线（已存在同名则激活并改为 main），并自动重分类会议 */
export async function promoteToMainline(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  body: { name?: string; scopeId?: string | null; description?: string | null },
): Promise<{ ok: boolean; id?: string; created?: boolean; sayDoRunId?: string | null; error?: string }> {
  const name = (body.name ?? '').trim();
  if (!name) return { ok: false, error: 'name required' };
  if (!workspaceId) return { ok: false, error: '请先选择工作区，再维护战略线。' };

  // 若未传 scopeId，按项目名自动关联 mn_scopes
  let scopeId = body.scopeId ?? null;
  if (!scopeId) {
    try {
      const s = await deps.db.query(
        `SELECT id::text AS id FROM mn_scopes WHERE workspace_id = $1::uuid AND name = $2 LIMIT 1`,
        [workspaceId, name],
      );
      scopeId = s.rows[0]?.id ?? null;
    } catch {
      /* ignore */
    }
  }

  // 检查是否已有同名战略线（如原为 branch/drift 或已归档）
  const existing = await deps.db.query(
    `SELECT id::text AS id FROM ceo_strategic_lines WHERE workspace_id = $1::uuid AND lower(trim(name)) = lower($2) LIMIT 1`,
    [workspaceId, name],
  );

  let id: string;
  let created = false;
  if (existing.rows[0]?.id) {
    id = String(existing.rows[0].id);
    await deps.db.query(
      `UPDATE ceo_strategic_lines
          SET kind = 'main',
              status = 'active',
              scope_id = COALESCE($2::uuid, scope_id),
              description = COALESCE(NULLIF($3, ''), description),
              updated_at = NOW()
        WHERE id = $1::uuid`,
      [id, scopeId, body.description ?? null],
    );
  } else {
    created = true;
    const ins = await deps.db.query(
      `INSERT INTO ceo_strategic_lines
         (scope_id, name, kind, alignment_score, status, description, metadata, workspace_id)
       VALUES ($1::uuid, $2, 'main', NULL, 'active', $3, $4::jsonb, $5::uuid)
       RETURNING id::text`,
      [
        scopeId,
        name,
        body.description ?? `由言行对账热点「${name}」升级为战略主线`,
        JSON.stringify({ promotedFrom: 'say-do-hotspot', promotedAt: new Date().toISOString() }),
        workspaceId,
      ],
    );
    id = String(ins.rows[0].id);
  }

  const re = await triggerMainlineReclassification(deps, workspaceId);
  return { ok: true, id, created, sayDoRunId: re.sayDoRunId };
}

/** 归档一条战略线（status='retired'，可随时恢复），并自动重分类会议 */
export async function archiveStrategicLine(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  id: string,
): Promise<{ ok: boolean; sayDoRunId?: string | null; error?: string }> {
  const r = await deps.db.query(
    `UPDATE ceo_strategic_lines
        SET status = 'retired', updated_at = NOW()
      WHERE id = $1::uuid
        AND ($2::uuid IS NULL OR workspace_id = $2::uuid)
      RETURNING id::text, workspace_id::text AS ws_id`,
    [id, workspaceId],
  );
  if (r.rows.length === 0) return { ok: false, error: 'not found' };
  const re = await triggerMainlineReclassification(deps, workspaceId ?? r.rows[0].ws_id ?? null);
  return { ok: true, sayDoRunId: re.sayDoRunId };
}

/** Only archive selected, still-active mainlines with zero meetings in the latest workspace audit. */
export async function archiveInactiveMainlines(deps: CeoEngineDeps, workspaceId: string, ids: string[]) {
  const result = await deps.db.query(
    `WITH latest AS (
       SELECT payload FROM ceo_say_do_audits WHERE workspace_id = $1::uuid
        ORDER BY generated_at DESC LIMIT 1
     )
     UPDATE ceo_strategic_lines l SET status = 'retired', updated_at = NOW()
      WHERE l.workspace_id = $1::uuid AND l.status = 'active' AND l.kind = 'main'
        AND l.id::text = ANY($2::text[])
        AND EXISTS (
          SELECT 1 FROM latest, jsonb_array_elements(latest.payload->'lines') line
           WHERE line->>'id' = l.id::text AND line->>'kind' = 'main' AND line->>'meetings' = '0'
        )
      RETURNING l.id`,
    [workspaceId, ids],
  );
  if (result.rows.length) await triggerMainlineReclassification(deps, workspaceId);
  return { ok: true, archived: result.rows.length };
}

/** 恢复一条已归档战略线（status='active'），并自动重分类会议 */
export async function restoreStrategicLine(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  id: string,
): Promise<{ ok: boolean; sayDoRunId?: string | null; error?: string }> {
  const r = await deps.db.query(
    `UPDATE ceo_strategic_lines
        SET status = 'active', updated_at = NOW()
      WHERE id = $1::uuid
        AND ($2::uuid IS NULL OR workspace_id = $2::uuid)
      RETURNING id::text, workspace_id::text AS ws_id`,
    [id, workspaceId],
  );
  if (r.rows.length === 0) return { ok: false, error: 'not found' };
  const re = await triggerMainlineReclassification(deps, workspaceId ?? r.rows[0].ws_id ?? null);
  return { ok: true, sayDoRunId: re.sayDoRunId };
}

export async function updateStrategicLine(
  deps: CeoEngineDeps,
  id: string,
  body: {
    name?: string;
    kind?: string;
    description?: string | null;
    alignmentScore?: number | null;
    status?: string;
    metadata?: Record<string, any>;
    workspaceId?: string | null;
  },
): Promise<{ ok: boolean; sayDoRunId?: string | null; error?: string }> {
  const sets: string[] = [];
  const params: any[] = [];
  if (body.name !== undefined) { params.push(body.name); sets.push(`name = $${params.length}`); }
  if (body.kind !== undefined) {
    if (!STRATEGIC_KINDS.includes(body.kind)) return { ok: false, error: 'invalid kind' };
    params.push(body.kind); sets.push(`kind = $${params.length}`);
  }
  if (body.description !== undefined) { params.push(body.description); sets.push(`description = $${params.length}`); }
  if (body.alignmentScore !== undefined) {
    const score = body.alignmentScore != null ? Math.max(0, Math.min(1, body.alignmentScore)) : null;
    params.push(score); sets.push(`alignment_score = $${params.length}`);
  }
  if (body.status !== undefined) {
    if (!STRATEGIC_STATUSES.includes(body.status)) return { ok: false, error: 'invalid status' };
    params.push(body.status); sets.push(`status = $${params.length}`);
  }
  if (body.metadata !== undefined) { params.push(body.metadata); sets.push(`metadata = $${params.length}`); }
  if (sets.length === 0) return { ok: false, error: 'no fields to update' };
  sets.push(`updated_at = NOW()`);
  params.push(id);
  const r = await deps.db.query(
    `UPDATE ceo_strategic_lines SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING id::text, workspace_id::text AS ws_id`,
    params,
  );
  if (r.rows.length === 0) return { ok: false, error: 'not found' };
  const re = await triggerMainlineReclassification(deps, body.workspaceId ?? r.rows[0].ws_id ?? null);
  return { ok: true, sayDoRunId: re.sayDoRunId };
}

export async function deleteStrategicLine(
  deps: CeoEngineDeps,
  id: string,
  workspaceId?: string | null,
): Promise<{ ok: boolean; sayDoRunId?: string | null; error?: string }> {
  const r = await deps.db.query(
    `DELETE FROM ceo_strategic_lines WHERE id = $1 RETURNING id::text, workspace_id::text AS ws_id`,
    [id],
  );
  if (r.rows.length === 0) return { ok: false, error: 'not found' };
  const re = await triggerMainlineReclassification(deps, workspaceId ?? r.rows[0].ws_id ?? null);
  return { ok: true, sayDoRunId: re.sayDoRunId };
}

/** 近 N 天会议数（v_mn_meeting，ADR-005 G0.1；原查询引用了不存在的 mn_meetings 表） */
export async function countRecentMeetings(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  days = 7,
): Promise<number> {
  try {
    const m = await deps.db.query(
      `SELECT COUNT(*)::int AS n FROM v_mn_meeting
        WHERE meeting_date > NOW() - make_interval(days => $2::int)
          AND ${wsFilterClause(1)}`,
      [workspaceId, days],
    );
    return Number(m.rows[0]?.n ?? 0);
  } catch {
    return 0;
  }
}
