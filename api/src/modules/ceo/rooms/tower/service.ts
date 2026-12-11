// Tower · 协调房间 service
// 主要复用 v_commitment_ledger（ADR-005 L3 视图，只含 active 承诺），CEO 视角聚合：谁欠谁/卡点/节奏脉搏/精力透支

import type { CeoEngineDeps } from '../../types.js';
import { computeResponsibilityClarity } from './aggregator.js';
import { overdueWhere } from './ledger.js';
import { planningDay } from '../../planning/calendar.js';
import { wsFilterClause } from '../../shared/wsFilter.js';

/**
 * 列承诺 — 优先 mn_commitments + JOIN mn_people / assets；表不存在则空
 *
 * mn_commitments schema (002-people-axis.sql):
 *   id, meeting_id, person_id (owner), text, due_at, state, progress, ...
 * 没有 beneficiary 字段；样例的 beneficiary_* 退化为 null。
 * meeting title 从 assets (asset_type='meeting_minutes') 取。
 */
export async function listCommitmentsByStatus(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  filter: { scopeId?: string; status?: string; windowDays?: number; includeHistory?: boolean },
): Promise<{
  items: any[];
  historicalCount: number;
  windowDays: number;
  source: 'mn' | 'empty';
  /** LIMIT 前的总数（来自 COUNT(*) OVER ()），用来看清「还有多少没显示」 */
  total: number;
  /** true = 结果被 LIMIT 截断 */
  truncated: boolean;
}> {
  const windowDays = filter.includeHistory ? 0 : (filter.windowDays ?? 60);
  try {
    const where: string[] = [];
    const params: any[] = [];
    if (filter.status) {
      // 样例 status="in_progress" → mn 用 ('on_track','at_risk')
      const stateMap: Record<string, string[]> = {
        in_progress: ['on_track', 'at_risk'],
        done: ['done'],
        overdue: ['slipped'],
      };
      const states = stateMap[filter.status] ?? [filter.status];
      params.push(states);
      where.push(`c.state = ANY($${params.length}::text[])`);
    }
    if (filter.scopeId) {
      params.push([filter.scopeId]);
      where.push(`c.scope_ids && $${params.length}::uuid[]`);
    }
    params.push(workspaceId);
    const wsIdx = params.length;
    where.push(wsFilterClause(wsIdx, 'c.workspace_id'));

    const baseWhere = where.join(' AND ');
    const windowClause =
      windowDays > 0
        ? ` AND (COALESCE(m.meeting_date, c.created_at) >= NOW() - make_interval(days => $${params.length + 1}::int) OR c.due_at >= NOW() - INTERVAL '30 days')`
        : '';
    const queryParams = windowDays > 0 ? [...params, windowDays] : params;

    const [r, histRes] = await Promise.all([
      deps.db.query(
        `SELECT c.id::text, c.meeting_id::text AS source_meeting_id,
                c.text AS what, c.due_at, c.state,
                COALESCE(m.meeting_date, c.created_at) AS created_at,
                p.id::text AS owner_personId,
                c.owner_name,
                p.role AS owner_personRole,
                COALESCE(m.title, a.title) AS source_meeting_title,
                COUNT(*) OVER ()::int AS window_total,
                CASE WHEN c.due_at IS NOT NULL AND c.due_at < NOW()
                     THEN EXTRACT(DAY FROM (NOW() - c.due_at))::int ELSE 0 END AS days_overdue_raw           FROM v_commitment_ledger c
           LEFT JOIN v_mn_meeting m ON m.id::text = c.meeting_id::text
           LEFT JOIN mn_people p ON p.id = c.person_id
           LEFT JOIN assets a ON a.id = c.meeting_id::text
          WHERE ${baseWhere}${windowClause}
          ORDER BY COALESCE(m.meeting_date, c.created_at) DESC NULLS LAST, c.due_at NULLS LAST
          LIMIT 120`,
        queryParams,
      ),
      windowDays > 0
        ? deps.db
            .query(
              `SELECT COUNT(*)::int AS n
                 FROM v_commitment_ledger c
                 LEFT JOIN v_mn_meeting m ON m.id::text = c.meeting_id::text
                WHERE ${baseWhere}
                  AND c.state <> 'done' AND c.state <> 'cancelled'
                  AND COALESCE(m.meeting_date, c.created_at) < NOW() - make_interval(days => $${params.length + 1}::int)
                  AND (c.due_at IS NULL OR c.due_at < NOW() - INTERVAL '30 days')`,
              queryParams,
            )
            .catch(() => ({ rows: [{ n: 0 }] }))
        : Promise.resolve({ rows: [{ n: 0 }] }),
    ]);

    const items = r.rows.map((row) => ({
      id: row.id,
      owner_name: row.owner_name,
      owner_personId: row.owner_personid ?? row.owner_personId ?? null,
      owner_personRole: row.owner_personrole ?? row.owner_personRole ?? null,
      beneficiary_name: null,
      beneficiary_personId: null,
      beneficiary_personRole: null,
      what: row.what,
      due_at: row.due_at,
      created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
      days_overdue: Math.max(0, Number(row.days_overdue_raw ?? 0)),
      status: row.state,
      source_meeting_id: row.source_meeting_id,
      source_meeting_title: row.source_meeting_title ?? null,
    }));
    const historicalCount = Number(histRes.rows[0]?.n ?? 0);
    // 窗口函数给的是 LIMIT 前的行数；rows.length 只反映这一页
    const total = Number(r.rows[0]?.window_total ?? items.length);
    return { items, historicalCount, windowDays, source: 'mn', total, truncated: total > items.length };
  } catch {
    return { items: [], historicalCount: 0, windowDays, source: 'empty', total: 0, truncated: false };
  }
}

export async function listBlockers(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string,
  opts: { windowDays?: number } = {},
): Promise<{
  items: Array<{ id: string; name: string; days: number; text: string; warn: boolean; ownerPersonId: string | null }>;
  /** LIMIT 前的卡点总数（COUNT(*) OVER ()） */
  total: number;
  /** true = 查询失败，前端必须显示「查不到」，不能渲染成「没有卡点」 */
  degraded: boolean;
}> {
  // 卡点定义：近 90 天内产生、且已超期或停滞超过 14 天的活跃承诺（排除半年前未清理的陈年积压占坑）
  const windowDays = opts.windowDays ?? 90;
  try {
    const r = await deps.db.query(
      `SELECT c.id::text AS id, c.text AS what, c.person_id::text AS owner_person_id,
              c.owner_name,
              c.due_at, COALESCE(m.meeting_date, c.created_at) AS eff_at,
              EXTRACT(DAY FROM (NOW() - COALESCE(c.due_at, m.meeting_date, c.created_at)))::int AS days_late,
              COUNT(*) OVER ()::int AS window_total
         FROM v_commitment_ledger c
         LEFT JOIN v_mn_meeting m ON m.id::text = c.meeting_id::text
        WHERE c.state IN ('on_track','at_risk','slipped')
          AND ($2::uuid[] IS NULL OR c.scope_ids && $2::uuid[])
          AND COALESCE(m.meeting_date, c.created_at) >= NOW() - make_interval(days => $3::int)
          AND COALESCE(c.due_at, m.meeting_date, c.created_at) < NOW() - INTERVAL '14 days'
          AND ${wsFilterClause(1, 'c.workspace_id')}
        ORDER BY (c.due_at IS NOT NULL AND c.due_at < NOW()) DESC, days_late DESC NULLS LAST
        LIMIT 8`,
      [workspaceId, scopeId ? [scopeId] : null, windowDays],
    );
    return {
      degraded: false,
      total: Number(r.rows[0]?.window_total ?? r.rows.length),
      items: r.rows.map((row) => {
        const rawOwner = String(row.owner_name ?? '').trim();
        const ownerLabel = !rawOwner || /^(说话人|Speaker|未知|机主|全团队|双方)/.test(rawOwner) ? '未具名（待认领）' : rawOwner;
        const dueNote = row.due_at ? `截止 ${new Date(row.due_at).toISOString().slice(0, 10)}` : '无截止日';
        return {
          id: String(row.id ?? ''),
          name: row.what,
          days: Math.max(0, Number(row.days_late ?? 0)),
          text: `${ownerLabel} · ${dueNote}`,
          warn: Number(row.days_late ?? 0) >= 28,
          ownerPersonId: row.owner_person_id ?? null,
        };
      }),
    };
  } catch {
    // G-T2：失败必须可区分。空列表 + degraded=false 才是「真的没有卡点」
    return { items: [], total: 0, degraded: true };
  }
}

export async function getRhythmPulse(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  filter: { scopeId?: string; weeks?: number },
): Promise<{
  weeks: Array<{ weekStart: string; mainHours: number; firefightingHours: number; branchHours: number }>;
  /** null = 没有用户设定的周预算（见 D-M3），前端不画计划线 */
  planLine: number | null;
}> {
  const weeks = filter.weeks ?? 8;
  const r = await deps.db.query(
    `SELECT week_start, kind, COALESCE(SUM(hours), 0)::numeric AS h
       FROM ceo_attention_alloc
      WHERE ($1::uuid IS NULL OR scope_id = $1::uuid)
        AND week_start >= (DATE_TRUNC('week', NOW())::date - ($2::int * 7) * INTERVAL '1 day')
        AND ${wsFilterClause(3)}
      GROUP BY week_start, kind
      ORDER BY week_start`,
    [filter.scopeId ?? null, weeks, workspaceId],
  );

  // P6.13：支线也返回（方向房间的每周时间走势按 主线 / 支线 / 救火 堆叠）
  const buckets = new Map<string, { main: number; firefighting: number; branch: number }>();
  for (const row of r.rows) {
    // week_start 是 DATE：pg 读出来是 Date 对象，String() 会变成「Mon Oct 12 …」按字母排序（12 月排到 10 月前）。统一成 YYYY-MM-DD
    const key = planningDay(row.week_start);
    if (!key) continue;
    const cur = buckets.get(key) ?? { main: 0, firefighting: 0, branch: 0 };
    if (row.kind === 'main') cur.main = Number(row.h);
    if (row.kind === 'firefighting') cur.firefighting = Number(row.h);
    if (row.kind === 'branch') cur.branch = Number(row.h);
    buckets.set(key, cur);
  }
  const result = Array.from(buckets.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => ({ weekStart: k, mainHours: v.main, firefightingHours: v.firefighting, branchHours: v.branch }));

  // 计划线不再写死 20h：用户从没设过这个预算，拿它做「主线被稀释」的判据是伪基准
  return { weeks: result, planLine: null };
}

export async function getTowerDashboard(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string,
): Promise<{
  question: string;
  metric: { label: string; value: string; delta: string };
  /** null = 无样本或查询失败，前端显示 '—' */
  responsibilityClarity: number | null;
  commitmentStats: { proposed: number; in_progress: number; overdue: number; done: number; total: number };
  topBlockers: Array<{ name: string; days: number; text: string; warn: boolean; ownerPersonId: string | null }>;
  /** 卡点总数：首屏只列前 5 条，用它显示「还有多少没列」 */
  blockerTotal: number;
  blockersDegraded: boolean;
}> {
  const responsibilityClarity = await computeResponsibilityClarity(deps, workspaceId, scopeId);
  const blockers = await listBlockers(deps, workspaceId, scopeId);

  let stats = { proposed: 0, in_progress: 0, overdue: 0, done: 0, total: 0 };
  try {
    const r = await deps.db.query(
      `SELECT state, COUNT(*)::int AS n
         FROM v_commitment_ledger
        WHERE ${wsFilterClause(1)}
        GROUP BY state`,
      [workspaceId],
    );
    for (const row of r.rows) {
      const s = row.state as string;
      const n = Number(row.n);
      // mn_commitments.state ∈ {on_track, at_risk, done, slipped}
      if (s === 'done') stats.done += n;
      else stats.in_progress += n;
      stats.total += n;
    }
    // G-T1：逾期单独一条 COUNT，只算有截止日且超过宽限的活跃承诺。
    // 不再从 state='slipped' 推导——那会把「无截止日」也算成逾期。
    const o = await deps.db.query(
      `SELECT COUNT(*)::int AS n FROM v_commitment_ledger
        WHERE state NOT IN ('done','cancelled') AND ${overdueWhere()} AND ${wsFilterClause(1)}`,
      [workspaceId],
    );
    stats.overdue = Number(o.rows[0]?.n ?? 0);
    // proposed: 没有 due_at 的承诺视为新提
    try {
      const p = await deps.db.query(
        `SELECT COUNT(*)::int AS n FROM v_commitment_ledger
          WHERE state IN ('on_track','at_risk') AND due_at IS NULL
            AND ${wsFilterClause(1)}`,
        [workspaceId],
      );
      stats.proposed = Number(p.rows[0]?.n ?? 0);
    } catch { /* ignore */ }
  } catch {
    // 表不存在或 schema 差异
  }

  return {
    question: '谁欠谁什么? 卡在哪?',
    metric: {
      label: '责任清晰度（真人+死线）',
      // 没有样本时显示 '—'：0% 会被读成「责任全不清楚」，是另一种伪信号
      value: responsibilityClarity === null ? '—' : `${(responsibilityClarity * 100).toFixed(0)}%`,
      delta: responsibilityClarity === null ? '近90天 · 无样本' : '近90天',
    },
    responsibilityClarity,
    commitmentStats: stats,
    topBlockers: blockers.items.slice(0, 5),
    blockerTotal: blockers.total,
    blockersDegraded: blockers.degraded,
  };
}

// ─── samples-s 对齐：post-meeting + deficit ──────────────────────

/**
 * GET /tower/post-meeting — 上次会议未关闭的判断 (mn_judgments) 列表
 */
export async function getPostMeeting(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string,
): Promise<{
  last_meeting: { id: string; title: string; date: string; duration_min: number | null } | null;
  unresolved_items: Array<{
    id: string;
    what: string;
    raised_by: string | null;
    owner_name: string | null;
    owner_personId: string | null;
    since_days: number;
  }>;
}> {
  let last: any = null;
  // 真实会议数据存在 assets 表 (type='meeting_minutes'), mn_meetings 在当前 schema
  // 不存在或为空. 直接 query assets, 通过 mn_scope_members 关联到 scope.
  try {
    const m = await deps.db.query(
      `SELECT a.id::text, a.title,
              a.created_at::text AS date,
              CASE WHEN a.metadata->>'duration_min' ~ '^-?\\d+(\\.\\d+)?$'
                   THEN (a.metadata->>'duration_min')::numeric
                   ELSE NULL END AS duration_minutes
         FROM assets a
         LEFT JOIN mn_scope_members sm ON sm.meeting_id::text = a.id::text
        WHERE a.type = 'meeting_minutes'
          AND ($1::uuid IS NULL OR sm.scope_id = $1::uuid)
          AND ${wsFilterClause(2, 'a.workspace_id')}
        ORDER BY a.created_at DESC
        LIMIT 1`,
      [scopeId ?? null, workspaceId],
    );
    if (m.rows[0]) {
      last = {
        id: String(m.rows[0].id),
        title: String(m.rows[0].title ?? '未命名'),
        date: m.rows[0].date ? String(m.rows[0].date).slice(0, 10) : '',
        duration_min: m.rows[0].duration_minutes != null ? Number(m.rows[0].duration_minutes) : null,
      };
    }
  } catch { /* ignore */ }

  const unresolved: Array<any> = [];
  if (last) {
    try {
      // 取该会议的 mn_judgments 作 unresolved (列名: abstracted_from_meeting_id / author_person_id)
      const r = await deps.db.query(
        `SELECT j.id::text, j.text AS what, j.domain AS kind,
                p.canonical_name AS raised_by_name,
                EXTRACT(DAY FROM (NOW() - j.created_at))::int AS days
           FROM v_judgment_reuse j
           LEFT JOIN mn_people p ON p.id = j.author_person_id
          WHERE j.abstracted_from_meeting_id = $1::uuid
            AND ${wsFilterClause(2, 'j.workspace_id')}
          ORDER BY j.created_at DESC
          LIMIT 5`,
        [last.id, workspaceId],
      );
      for (const row of r.rows) {
        unresolved.push({
          id: String(row.id),
          what: String(row.what ?? ''),
          raised_by: row.raised_by_name ?? null,
          owner_name: null,
          owner_personId: null,
          since_days: Number(row.days ?? 0),
        });
      }
    } catch { /* ignore */ }
  }

  return { last_meeting: last, unresolved_items: unresolved };
}

/**
 * GET /tower/deficit?userId=system — 个人精力 gauge
 */
export async function getDeficit(
  deps: CeoEngineDeps,
  filter: { userId?: string; workspaceId?: string | null },
): Promise<{
  weekStart: string;
  stale: boolean;
  energyGauge: { value: number; label: string; color: string };
  metrics: Array<{ key: string; actual: number; budget: number; unit: string; status: string; delta: string }>;
}> {
  const userId = filter.userId ?? 'system';
  const wsId = filter.workspaceId ?? null;
  const r = await deps.db.query(
    `SELECT week_start, total_hours, deep_focus_hours, meeting_hours, target_focus_hours
       FROM ceo_time_roi
      WHERE user_id = $1
        AND ${wsFilterClause(2)}
      ORDER BY week_start DESC
      LIMIT 1`,
    [userId, wsId],
  );
  const row = r.rows[0];
  const weekDate = row?.week_start ? new Date(row.week_start) : null;
  const weekStart = weekDate && Number.isFinite(weekDate.getTime())
    ? weekDate.toISOString().slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  const stale = !weekDate || (Date.now() - weekDate.getTime() > 14 * 86_400_000);

  const total = Number(row?.total_hours ?? 0);
  const deep = Number(row?.deep_focus_hours ?? 0);
  const target = Number(row?.target_focus_hours ?? 18);
  const meetings = Number(row?.meeting_hours ?? 0);
  const budget_total = 50;

  // 综合精力 0..1: 深度专注达成度 0.5 + (1 - 工时超支比) 0.3 + (1 - 会议占比) 0.2
  const focusRatio = target > 0 ? Math.min(1, deep / target) : 0;
  const overworkPenalty = total > 0 ? Math.max(0, 1 - Math.max(0, total - budget_total) / budget_total) : 1;
  const meetingPenalty = total > 0 ? Math.max(0, 1 - meetings / total) : 1;
  const energy = Number((focusRatio * 0.5 + overworkPenalty * 0.3 + meetingPenalty * 0.2).toFixed(2));

  let label = '精力健康';
  let color = '#7FD6A0';
  if (energy < 0.45) { label = '精力赤字'; color = '#C46A50'; }
  else if (energy < 0.65) { label = '需要恢复'; color = '#C8A15C'; }

  const status = (actual: number, budget: number, higherBetter: boolean): string => {
    if (higherBetter) return actual >= budget ? 'ok' : 'under_budget';
    return actual <= budget ? 'ok' : 'over_budget';
  };
  const fmtDelta = (a: number, b: number, unit: string) => {
    const d = a - b;
    return `${d > 0 ? '+' : ''}${d.toFixed(d % 1 === 0 ? 0 : 1)}${unit}`;
  };

  return {
    weekStart,
    stale,
    energyGauge: { value: energy, label: stale ? '数据已过期' : label, color: stale ? '#8A8170' : color },
    metrics: [
      {
        key: '本周工时',
        actual: total,
        budget: budget_total,
        unit: 'h',
        status: status(total, budget_total, false),
        delta: fmtDelta(total, budget_total, 'h'),
      },
      {
        key: '深度专注',
        actual: deep,
        budget: target,
        unit: 'h',
        status: status(deep, target, true),
        delta: fmtDelta(deep, target, 'h'),
      },
      {
        key: '会议消耗',
        actual: meetings,
        budget: 24,
        unit: 'h',
        status: status(meetings, 24, false),
        delta: fmtDelta(meetings, 24, 'h'),
      },
    ],
  };
}

// ─── 写入端点 (Phase 1 输入接入层) ──────────────────────────

const ATTENTION_KINDS = ['main', 'branch', 'firefighting'];

function isoWeekStart(input?: string): string {
  const d = input ? new Date(input) : new Date();
  const dow = (d.getDay() + 6) % 7; // 0 = Mon
  const m = new Date(d);
  m.setDate(d.getDate() - dow);
  return m.toISOString().slice(0, 10);
}

export async function upsertAttentionAlloc(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  body: {
    weekStart?: string;
    kind?: string;
    hours?: number;
    userId?: string | null;
    scopeId?: string | null;
    projectId?: string | null;
    source?: string;
  },
): Promise<{ ok: boolean; id?: string; error?: string }> {
  if (!body.kind || !ATTENTION_KINDS.includes(body.kind)) {
    return { ok: false, error: 'kind must be main|branch|firefighting' };
  }
  if (typeof body.hours !== 'number' || body.hours < 0) {
    return { ok: false, error: 'hours must be a non-negative number' };
  }
  if (!workspaceId) return { ok: false, error: 'workspace required for write' };
  const weekStart = isoWeekStart(body.weekStart);
  // 同一 (week, scope|user|project, kind) 视为同一行 → 先删后插实现 upsert
  // (表无 UNIQUE 约束，避免误判 NULL，因此手动按业务键去重)
  await deps.db.query(
    `DELETE FROM ceo_attention_alloc
      WHERE week_start = $1
        AND kind = $2
        AND COALESCE(scope_id::text,'') = COALESCE($3::text,'')
        AND COALESCE(user_id,'') = COALESCE($4,'')
        AND COALESCE(project_id::text,'') = COALESCE($5::text,'')
        AND workspace_id = $6`,
    [weekStart, body.kind, body.scopeId ?? null, body.userId ?? null, body.projectId ?? null, workspaceId],
  );
  const r = await deps.db.query(
    `INSERT INTO ceo_attention_alloc (week_start, kind, hours, scope_id, user_id, project_id, source, workspace_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id::text`,
    [
      weekStart,
      body.kind,
      body.hours,
      body.scopeId ?? null,
      body.userId ?? null,
      body.projectId ?? null,
      body.source ?? 'manual',
      workspaceId,
    ],
  );
  return { ok: true, id: r.rows[0].id };
}
