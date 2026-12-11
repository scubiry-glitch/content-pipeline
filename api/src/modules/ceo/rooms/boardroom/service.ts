// Boardroom · 董事会房间 service
// 关切雷达 / 预读包 / 承诺追踪 / 反方演练 读取 + 聚合
//
// scope 多选: 所有 list 函数接受 scopeIds: string[] (可选)
//   undefined / [] → 不过滤
//   非空 → SQL `WHERE scope_id = ANY($1::uuid[])`
//
// 承诺源 union (R2-1 B):
//   listPromises 同时拉 ceo_board_promises (CEO 自填) + mn_commitments (来自人物轴)
//   返回 source 字段区分

import type { CeoEngineDeps } from '../../types.js';
import { computeForwardPct } from './aggregator.js';
import { wsFilterClause } from '../../shared/wsFilter.js';
import { overdueWhere } from '../tower/ledger.js';

interface ScopeFilter {
  scopeIds?: string[];
}

function scopeIdsParam(ids?: string[]): string[] | null {
  return ids && ids.length > 0 ? ids : null;
}

export async function listDirectors(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  filter: ScopeFilter,
): Promise<{ items: any[] }> {
  const ids = scopeIdsParam(filter.scopeIds);
  // 编辑入口在 meeting-notes 人轴 → 人物管理 (写 ceo_person_agent_links)
  // 这里只是只读 LEFT JOIN，无绑定时 expert_binding=null
  let rows: any[] = [];
  try {
    const r = await deps.db.query(
      `SELECT d.id::text, d.name, d.role, d.weight, d.scope_id::text,
              l.expert_id, ep.name AS expert_name
         FROM ceo_directors d
         LEFT JOIN ceo_person_agent_links l
           ON l.person_id = d.id
          AND (l.workspace_id = d.workspace_id OR l.workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
         LEFT JOIN expert_profiles ep ON ep.expert_id = l.expert_id
        WHERE ($1::uuid[] IS NULL OR d.scope_id = ANY($1::uuid[]))
          AND ${wsFilterClause(2, 'd.workspace_id')}
        ORDER BY d.weight DESC, d.name`,
      [ids, workspaceId],
    );
    rows = r.rows;
  } catch {
    // expert_profiles 可能不存在 (expert-library 未启用) — 退化为不带 expert_binding
    const r = await deps.db.query(
      `SELECT d.id::text, d.name, d.role, d.weight, d.scope_id::text,
              l.expert_id, NULL::text AS expert_name
         FROM ceo_directors d
         LEFT JOIN ceo_person_agent_links l
           ON l.person_id = d.id
          AND (l.workspace_id = d.workspace_id OR l.workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
        WHERE ($1::uuid[] IS NULL OR d.scope_id = ANY($1::uuid[]))
          AND ${wsFilterClause(2, 'd.workspace_id')}
        ORDER BY d.weight DESC, d.name`,
      [ids, workspaceId],
    ).catch(() => ({ rows: [] as any[] }));
    rows = r.rows;
  }
  const items = rows.map((row) => ({
    id: row.id,
    name: row.name,
    role: row.role,
    weight: row.weight,
    scope_id: row.scope_id,
    personId: row.id,
    expert_binding: row.expert_id ? { expert_id: row.expert_id, name: row.expert_name ?? row.expert_id } : null,
  }));
  return { items };
}

export interface ConcernsCounts {
  pending: number;
  answered: number;
  superseded: number;
}

export async function listConcerns(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  filter: { directorId?: string; status?: string; scopeIds?: string[]; includeResolved?: boolean },
): Promise<{
  items: any[];
  /** LIMIT 前的真实条数；items.length 只是本页 */
  total: number;
  truncated: boolean;
  /** null = 计数查询失败；调用方必须显示为「不可用」，不能退化成 0 */
  counts: ConcernsCounts | null;
  degraded: boolean;
  itemsDegraded: boolean;
  errors: { items?: string; counts?: string };
}> {
  const where: string[] = [];
  const params: any[] = [];
  if (filter.directorId) {
    params.push(filter.directorId);
    where.push(`c.director_id = $${params.length}`);
  }
  if (filter.status) {
    params.push(filter.status);
    where.push(`c.status = $${params.length}`);
  } else if (!filter.includeResolved) {
    where.push(`c.status = 'pending'`);
  }
  const ids = scopeIdsParam(filter.scopeIds);
  if (ids) {
    params.push(ids);
    where.push(`d.scope_id = ANY($${params.length}::uuid[])`);
  }
  params.push(workspaceId);
  where.push(wsFilterClause(params.length, 'c.workspace_id'));
  const settled = <T>(p: Promise<T>) =>
    p.then((v) => ({ ok: true as const, v }), (e: unknown) => ({ ok: false as const, e }));
  const [itemsRes, countsRes] = await Promise.all([
    settled(
      deps.db.query(
        `SELECT c.id::text, c.director_id::text, c.topic, c.status,
              c.raised_count, c.raised_at, c.source_meeting_id::text,
              c.resolution, c.resolved_at,
              d.name AS director_name, d.role AS director_role,
              COUNT(*) OVER ()::int AS window_total
         FROM ceo_director_concerns c
         LEFT JOIN ceo_directors d ON d.id = c.director_id
        WHERE ${where.join(' AND ')}
        ORDER BY c.raised_at DESC
        LIMIT 80`,
        params,
      ),
    ),
    settled(
      deps.db.query(
        `SELECT c.status, COUNT(*)::int AS n
           FROM ceo_director_concerns c
           LEFT JOIN ceo_directors d ON d.id = c.director_id
          WHERE ($1::uuid[] IS NULL OR d.scope_id = ANY($1::uuid[]))
            AND ${wsFilterClause(2, 'c.workspace_id')}
          GROUP BY c.status`,
        [ids, workspaceId],
      ),
    ),
  ]);
  let counts: ConcernsCounts | null = null;
  if (countsRes.ok) {
    counts = { pending: 0, answered: 0, superseded: 0 };
    for (const row of countsRes.v.rows) {
      if (row.status in counts) (counts as any)[row.status] = Number(row.n);
    }
  }
  const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const concernRows = itemsRes.ok ? itemsRes.v.rows : [];
  const concernTotal = concernRows.length > 0 ? Number(concernRows[0].window_total ?? concernRows.length) : 0;
  return {
    items: concernRows,
    total: concernTotal,
    truncated: concernRows.length < concernTotal,
    counts,
    degraded: !itemsRes.ok || !countsRes.ok,
    itemsDegraded: !itemsRes.ok,
    errors: {
      ...(itemsRes.ok ? {} : { items: errMsg(itemsRes.e) }),
      ...(countsRes.ok ? {} : { counts: errMsg(countsRes.e) }),
    },
  };
}

/**
 * 是否存在可被 boardroom-brief-toc 重新汇编的 draft brief。
 * 判定条件与 pipelines/prompts/index.ts 的 loadPromptCtx 保持一致：
 * status='draft'，scope 与 workspace 均可空（NULL = 不限）。
 */
export async function hasDraftBrief(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string | null,
): Promise<boolean> {
  const r = await deps.db.query(
    `SELECT 1
       FROM ceo_briefs
      WHERE status = 'draft'
        AND ($1::uuid IS NULL OR scope_id = $1::uuid)
        AND ($2::uuid IS NULL OR workspace_id = $2::uuid)
      LIMIT 1`,
    [scopeId ?? null, workspaceId ?? null],
  );
  return r.rows.length > 0;
}

export async function listBriefs(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  filter: { scopeIds?: string[]; session?: string },
): Promise<{ items: any[]; total: number; truncated: boolean }> {
  const where: string[] = [];
  const params: any[] = [];
  const ids = scopeIdsParam(filter.scopeIds);
  if (ids) {
    params.push(ids);
    where.push(`scope_id = ANY($${params.length}::uuid[])`);
  }
  if (filter.session) {
    params.push(filter.session);
    where.push(`board_session = $${params.length}`);
  }
  params.push(workspaceId);
  where.push(wsFilterClause(params.length));
  const r = await deps.db.query(
    `SELECT id::text, scope_id::text, board_session, version, toc, page_count,
            status, generated_run_id, generated_at, read_at, updated_at,
            COUNT(*) OVER ()::int AS window_total
       FROM ceo_briefs
      WHERE ${where.join(' AND ')}
      ORDER BY updated_at DESC
      LIMIT 30`,
    params,
  );
  const briefTotal = r.rows.length > 0 ? Number(r.rows[0].window_total ?? r.rows.length) : 0;
  return { items: r.rows, total: briefTotal, truncated: r.rows.length < briefTotal };
}

/**
 * P2 承诺单一出处：董事会承诺与塔台读同一份 v_commitment_ledger，不再把
 * ceo_board_promises 与承诺账本混拼成两份口径。
 *
 * 但「同一份账本」不等于「同一套判定」：塔台有 7 天宽限、只把有截止日的算逾期，
 * 这里既不算逾期也没有宽限。所以面板文案只能写「看谁答应了什么」，
 * 不能写「与塔台实时一致」（G-B7 已改）。
 *
 * 董事承担的承诺排在最前：董事会厅最该先看到的是董事本人答应的事。
 * 归属靠 `ceo_directors.name = c.owner_name` 判等（董事名是人工维护的短名），
 * 匹配不上的归入「其他归属人」，不假装是董事会专属承诺。
 */
export async function listPromises(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  /**
   * focus='board'（P6.12）：只要该向董事会交代的——董事承担的，或已逾期的（与塔台同一判定：
   * 有截止日、过了 7 天宽限、未办结/作废）。其余承诺去塔台的承诺看板看，这里不再铺满全账本。
   */
  filter: { briefId?: string; scopeIds?: string[]; focus?: 'board' },
): Promise<{ items: any[]; total: number; truncated: boolean; directorOwned: number; ledgerTotal?: number }> {
  const ids = scopeIdsParam(filter.scopeIds);
  const items: any[] = [];
  let total = 0;
  let directorOwned = 0;
  let ledgerTotal: number | undefined;

  const directorMatch = `EXISTS (
            SELECT 1 FROM ceo_directors d
             WHERE d.workspace_id = c.workspace_id
               AND d.name = c.owner_name)`;
  const overdueMatch = `(COALESCE(c.state, '') NOT IN ('done','cancelled') AND ${overdueWhere('c')})`;
  const focusClause = filter.focus === 'board' ? `AND (${directorMatch} OR ${overdueMatch})` : '';
  // focus 模式下逾期的按最近滑掉的排前（去年就滑掉的旧账排后）
  const focusOrder = filter.focus === 'board' ? 'c.due_at DESC NULLS LAST, ' : '';

  try {
    const mn = await deps.db.query(
      `SELECT c.id::text, c.text AS what, c.owner_name AS owner,
              c.due_at, COALESCE(c.status, c.state) AS status, c.progress,
              c.meeting_id::text AS source_decision_id,
              'mn' AS source,
              p.id::text AS person_id, p.role AS person_role,
              ${directorMatch} AS owner_is_director,
              ${overdueMatch} AS overdue,
              COUNT(*) OVER ()::int AS window_total,
              COUNT(*) FILTER (WHERE ${directorMatch}) OVER ()::int AS director_owned_total
         FROM v_commitment_ledger c
         LEFT JOIN mn_people p ON c.person_id = p.id
        WHERE ($1::uuid[] IS NULL OR c.scope_ids && $1::uuid[])
          AND ${wsFilterClause(2, 'c.workspace_id')}
          ${focusClause}
        ORDER BY owner_is_director DESC, ${focusOrder}c.due_at NULLS LAST
        LIMIT 50`,
      [ids, workspaceId],
    );
    items.push(...mn.rows);
    total = mn.rows.length > 0 ? Number(mn.rows[0].window_total ?? mn.rows.length) : 0;
    directorOwned = mn.rows.length > 0 ? Number(mn.rows[0].director_owned_total ?? 0) : 0;
    if (filter.focus === 'board') {
      // 全账本条数：面板底部「其余 N 条在塔台」用
      const all = await deps.db.query(
        `SELECT COUNT(*)::int AS n FROM v_commitment_ledger c
          WHERE ($1::uuid[] IS NULL OR c.scope_ids && $1::uuid[])
            AND ${wsFilterClause(2, 'c.workspace_id')}`,
        [ids, workspaceId],
      );
      ledgerTotal = Number(all.rows[0]?.n ?? 0);
    }
  } catch {
    /* mn schema 不可用时跳过 */
  }

  // total 是 LIMIT 前的真实条数；items.length 只是本页
  return { items, total, truncated: items.length < total, directorOwned, ...(ledgerTotal !== undefined ? { ledgerTotal } : {}) };
}

export async function listRebuttals(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  filter: { briefId?: string; scopeIds?: string[] },
): Promise<{ items: any[]; total: number; truncated: boolean }> {
  const where: string[] = [];
  const params: any[] = [];
  if (filter.briefId) {
    params.push(filter.briefId);
    where.push(`brief_id = $${params.length}::uuid`);
  } else {
    const ids = scopeIdsParam(filter.scopeIds);
    if (ids) {
      params.push(ids);
      where.push(`scope_id = ANY($${params.length}::uuid[])`);
    }
  }
  params.push(workspaceId);
  where.push(wsFilterClause(params.length));
  const r = await deps.db.query(
    `SELECT id::text, brief_id::text, scope_id::text, attacker, attack_text,
            defense_text, strength_score, generated_run_id, created_at,
            COUNT(*) OVER ()::int AS window_total
       FROM ceo_rebuttal_rehearsals
      WHERE ${where.join(' AND ')}
      ORDER BY strength_score DESC NULLS LAST, created_at DESC
      LIMIT 20`,
    params,
  );
  const rebuttalTotal = r.rows.length > 0 ? Number(r.rows[0].window_total ?? r.rows.length) : 0;
  return { items: r.rows, total: rebuttalTotal, truncated: r.rows.length < rebuttalTotal };
}

/** Boardroom dashboard: 关切雷达 + 最新预读包 + 承诺状态 + forward_pct */
export async function getBoardroomDashboard(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeIds?: string[],
): Promise<{
  question: string;
  metric: { label: string; value: string; delta: string };
  concernsByStatus: { pending: number; answered: number; superseded: number };
  /** 首屏董事分组总数（列表只给前 5） */
  concernsTotal: number;
  topConcerns: Array<{
    name: string;
    personId: string | null;
    personRole: string | null;
    meta: string;
    text: string;
    warn: boolean;
  }>;
  forwardPct: number;
  promiseStats: { total: number; done: number; in_progress: number; late: number };
  appliedScopes?: Array<{ id: string; name: string; kind: string }>;
}> {
  const ids = scopeIdsParam(scopeIds);

  const cs = await deps.db.query(
    `SELECT c.status, COUNT(*)::int AS n
       FROM ceo_director_concerns c
       LEFT JOIN ceo_directors d ON d.id = c.director_id
      WHERE ($1::uuid[] IS NULL OR d.scope_id = ANY($1::uuid[]))
        AND ${wsFilterClause(2, 'c.workspace_id')}
      GROUP BY c.status`,
    [ids, workspaceId],
  );
  const concernsByStatus = { pending: 0, answered: 0, superseded: 0 };
  for (const r of cs.rows) {
    if (r.status in concernsByStatus) (concernsByStatus as any)[r.status] = r.n;
  }

  const top = await deps.db.query(
    `SELECT d.id::text AS director_id, d.name AS name, d.role AS role,
            COUNT(*)::int AS cnt, MAX(c.raised_at) AS last_raised,
            COUNT(DISTINCT d.id) OVER ()::int AS window_total
       FROM ceo_director_concerns c
       LEFT JOIN ceo_directors d ON d.id = c.director_id
      WHERE c.status = 'pending'
        AND ($1::uuid[] IS NULL OR d.scope_id = ANY($1::uuid[]))
        AND ${wsFilterClause(2, 'c.workspace_id')}
      GROUP BY d.id, d.name, d.role
      ORDER BY cnt DESC, last_raised DESC NULLS LAST
      LIMIT 5`,
    [ids, workspaceId],
  );
  // 首屏只列 5 位董事；concernsTotal 是分组后的真实人数（>5 时界面要说明）
  const concernsTotal = top.rows.length > 0 ? Number(top.rows[0].window_total ?? top.rows.length) : 0;
  const topConcerns = top.rows.map((r) => ({
    name: r.name ?? '匿名董事',
    personId: r.director_id ?? null,
    personRole: r.role ?? null,
    meta: `${r.cnt} 次 · ${r.role ?? ''}`.trim(),
    text: '待回应',
    warn: r.cnt >= 3,
  }));

  // forwardPct 用 brief.toc 算：多选时 scope_id = ANY(ids)，取最近更新的一份相关简报
  const forwardPct = await computeForwardPct(deps, workspaceId, ids ?? undefined);

  // P2 承诺单一出处：promiseStats 仅从 v_commitment_ledger 聚合（与塔台保持一致）
  const mnPs = await deps.db.query(
    `SELECT c.status, COUNT(*)::int AS n
       FROM v_commitment_ledger c
      WHERE ($1::uuid[] IS NULL OR c.scope_ids && $1::uuid[])
        AND ${wsFilterClause(2, 'c.workspace_id')}
      GROUP BY c.status`,
    [ids, workspaceId],
  ).catch(() => ({ rows: [] as any[] }));

  const promiseStats = { total: 0, done: 0, in_progress: 0, late: 0 };
  for (const r of mnPs.rows) {
    const status = String(r.status);
    const n = Number(r.n);
    promiseStats.total += n;
    // v_commitment_ledger.status: 'in_progress'|'at_risk'|'done'|'late'（兼容旧的 mn.state 值）
    if (status === 'done' || status === 'completed') promiseStats.done += n;
    else if (status === 'late' || status === 'slipped') promiseStats.late += n;
    else if (status === 'in_progress' || status === 'on_track' || status === 'at_risk') promiseStats.in_progress += n;
  }

  // appliedScopes 回显（多 scope 模式）
  let appliedScopes: Array<{ id: string; name: string; kind: string }> | undefined;
  if (ids && ids.length > 0) {
    try {
      const sc = await deps.db.query(
        `SELECT id::text, name, kind FROM mn_scopes
          WHERE id = ANY($1::uuid[])
            AND ${wsFilterClause(2)}`,
        [ids, workspaceId],
      );
      appliedScopes = sc.rows.map((row) => ({
        id: String(row.id),
        name: String(row.name),
        kind: String(row.kind),
      }));
    } catch {
      appliedScopes = ids.map((id) => ({ id, name: id, kind: 'unknown' }));
    }
  }

  return {
    question: '下次董事会我要带什么?',
    metric: {
      label: '前瞻占比',
      value: `${(forwardPct * 100).toFixed(0)}%`,
      delta: '本季',
    },
    concernsByStatus,
    concernsTotal,
    topConcerns,
    forwardPct,
    promiseStats,
    ...(appliedScopes ? { appliedScopes } : {}),
  };
}

// ─── 写入端点 (Phase 1 输入接入层) ──────────────────────────

export async function createDirector(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  body: { name?: string; role?: string | null; weight?: number; scopeId?: string | null; metadata?: Record<string, any> },
): Promise<{ ok: boolean; id?: string; error?: string }> {
  if (!body.name) return { ok: false, error: 'name required' };
  if (!workspaceId) return { ok: false, error: 'workspace required for write' };
  const r = await deps.db.query(
    `INSERT INTO ceo_directors (scope_id, name, role, weight, metadata, workspace_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id::text`,
    [body.scopeId ?? null, body.name, body.role ?? null, body.weight ?? 1.0, body.metadata ?? {}, workspaceId],
  );
  return { ok: true, id: r.rows[0].id };
}

export async function updateDirector(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  id: string,
  body: { name?: string; role?: string | null; weight?: number; metadata?: Record<string, any> },
): Promise<{ ok: boolean; error?: string }> {
  // 写路径不能依赖 ceoWorkspaceGuard（缺 workspace 时放行），也不复用 wsFilterClause（含 shared workspace）
  if (!workspaceId) return { ok: false, error: 'workspace required' };
  const sets: string[] = [];
  const params: any[] = [];
  if (body.name !== undefined) { params.push(body.name); sets.push(`name = $${params.length}`); }
  if (body.role !== undefined) { params.push(body.role); sets.push(`role = $${params.length}`); }
  if (body.weight !== undefined) { params.push(body.weight); sets.push(`weight = $${params.length}`); }
  if (body.metadata !== undefined) { params.push(body.metadata); sets.push(`metadata = $${params.length}`); }
  if (sets.length === 0) return { ok: false, error: 'no fields to update' };
  params.push(id);
  const idIdx = params.length;
  params.push(workspaceId);
  const wsIdx = params.length;
  const r = await deps.db.query(
    `UPDATE ceo_directors SET ${sets.join(', ')} WHERE id = $${idIdx} AND workspace_id = $${wsIdx}::uuid RETURNING id::text`,
    params,
  );
  if (r.rows.length === 0) return { ok: false, error: 'not found' };
  return { ok: true };
}

export async function deleteDirector(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  id: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!workspaceId) return { ok: false, error: 'workspace required' };
  const r = await deps.db.query(
    `DELETE FROM ceo_directors WHERE id = $1 AND workspace_id = $2::uuid RETURNING id::text`,
    [id, workspaceId],
  );
  if (r.rows.length === 0) return { ok: false, error: 'not found' };
  return { ok: true };
}

export async function createConcern(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  body: { directorId?: string; topic?: string; sourceMeetingId?: string | null },
): Promise<{ ok: boolean; id?: string; error?: string }> {
  if (!body.directorId || !body.topic) return { ok: false, error: 'directorId and topic required' };
  if (!workspaceId) return { ok: false, error: 'workspace required for write' };
  const r = await deps.db.query(
    `INSERT INTO ceo_director_concerns (director_id, topic, source_meeting_id, workspace_id)
     VALUES ($1, $2, $3, $4)
     RETURNING id::text`,
    [body.directorId, body.topic, body.sourceMeetingId ?? null, workspaceId],
  );
  return { ok: true, id: r.rows[0].id };
}

export async function updateConcernStatus(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  id: string,
  body: { status?: string; resolution?: string | null },
): Promise<{ ok: boolean; error?: string }> {
  if (!workspaceId) return { ok: false, error: 'workspace required' };
  if (!body.status) return { ok: false, error: 'status required' };
  if (!['pending', 'answered', 'superseded'].includes(body.status)) {
    return { ok: false, error: 'invalid status' };
  }
  const resolvedAt = body.status === 'answered' ? 'NOW()' : 'NULL';
  const r = await deps.db.query(
    `UPDATE ceo_director_concerns
        SET status = $1,
            resolution = $2,
            resolved_at = ${resolvedAt}
      WHERE id = $3 AND workspace_id = $4::uuid
      RETURNING id::text`,
    [body.status, body.resolution ?? null, id, workspaceId],
  );
  if (r.rows.length === 0) return { ok: false, error: 'not found' };
  return { ok: true };
}
