// Situation · 各方房间 service
// 利益相关方 / 外部信号 / Rubric 矩阵

import type { CeoEngineDeps } from '../../types.js';
import { computeCoverage, computeHorizon, computeBlindspots, REQUIRED_KINDS } from './aggregator.js';
import { wsFilterClause } from '../../shared/wsFilter.js';
import {
  listDerivedExternalStakeholders,
  listKnowledgeBaseSignals,
} from '../../../content-library/index.js';

const STAKEHOLDER_KINDS = ['customer', 'regulator', 'investor', 'press', 'partner', 'employee'] as const;

export async function listStakeholders(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  filter: { scopeId?: string; kind?: string },
): Promise<{ items: any[]; derivedCount: number }> {
  // P4 态势外部化：优先从 L0 外部实体 + App 2 知识库实时推导利益相关方，替代停在 4-5 月的手工示例数据
  let derived: any[] = [];
  try {
    derived = await listDerivedExternalStakeholders(deps.db as any, workspaceId, {
      scopeId: filter.scopeId,
      kind: filter.kind,
      limit: 16,
    });
  } catch {
    derived = [];
  }

  const where: string[] = [];
  const params: any[] = [];
  if (filter.scopeId) {
    params.push(filter.scopeId);
    where.push(`h.scope_id = $${params.length}`);
  }
  if (filter.kind) {
    params.push(filter.kind);
    where.push(`h.kind = $${params.length}`);
  }
  if (derived.length > 0) {
    // 已有 L0+知识库推导数据时，只合并近 90 天内人工维护的记录，过滤停在 4-5 月的旧 seed 数据
    where.push(`(h.created_at > NOW() - INTERVAL '90 days' OR h.last_signal_at > NOW() - INTERVAL '90 days')`);
  }
  params.push(workspaceId);
  where.push(wsFilterClause(params.length, 'h.workspace_id'));
  const r = await deps.db.query(
    `SELECT h.id::text, h.scope_id::text, h.name, h.kind, h.heat,
            h.last_signal_at, h.description, h.escalation_path,
            COUNT(s.id) FILTER (WHERE s.captured_at > NOW() - INTERVAL '30 days')::int AS signals_30d_count,
            (
              SELECT signal_text FROM ceo_external_signals
               WHERE stakeholder_id = h.id
               ORDER BY captured_at DESC LIMIT 1
            ) AS last_signal_summary
       FROM ceo_stakeholders h
       LEFT JOIN ceo_external_signals s ON s.stakeholder_id = h.id
      WHERE ${where.join(' AND ')}
      GROUP BY h.id
      ORDER BY h.heat DESC, h.last_signal_at DESC NULLS LAST`,
    params,
  );
  const seen = new Set(derived.map((d) => String(d.name).toLowerCase()));
  const manual = r.rows
    .filter((row) => !seen.has(String(row.name ?? '').toLowerCase()))
    .map((row) => ({ ...row, heat: Number(row.heat ?? 0), source: 'manual' }));

  const items = [...derived, ...manual].sort(
    (a, b) => Number(b.heat ?? 0) - Number(a.heat ?? 0),
  );
  return { items, derivedCount: derived.length };
}

export async function listSignals(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  filter: { stakeholderId?: string },
): Promise<{ items: any[]; kbCount: number }> {
  if (!filter.stakeholderId) {
    // 最近 14 天会议外部信号 + App 2 知识库非会议资料外部事实（去重）
    const r = await deps.db.query(
      `SELECT s.id::text, s.stakeholder_id::text, s.signal_text, s.source_url,
              s.sentiment, s.captured_at, s.ref_asset_id, h.name AS stakeholder_name, h.kind
         FROM ceo_external_signals s
         LEFT JOIN ceo_stakeholders h ON h.id = s.stakeholder_id
        WHERE s.captured_at > NOW() - INTERVAL '14 days'
          AND ${wsFilterClause(1, 's.workspace_id')}
        ORDER BY s.captured_at DESC
        LIMIT 12`,
      [workspaceId],
    );
    let kbSignals: any[] = [];
    try {
      kbSignals = await listKnowledgeBaseSignals(deps.db as any, workspaceId, { limit: 10 });
    } catch {
      kbSignals = [];
    }
    const ceoItems = r.rows.map((row) => ({ ...row, source_type: 'ceo_signal' }));
    return { items: [...ceoItems, ...kbSignals], kbCount: kbSignals.length };
  }
  const r = await deps.db.query(
    `SELECT id::text, signal_text, source_url, sentiment, captured_at, ref_asset_id
       FROM ceo_external_signals
      WHERE stakeholder_id = $1::uuid
        AND ${wsFilterClause(2)}
      ORDER BY captured_at DESC
      LIMIT 30`,
    [filter.stakeholderId, workspaceId],
  );
  return { items: r.rows, kbCount: 0 };
}

export async function getRubricMatrix(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string,
): Promise<{
  dimensions: string[];
  rows: Array<{
    stakeholderName: string;
    kind: string;
    scores: Record<string, number>;
    evidence: Record<string, string>;
    avg: number;
    computedAt: string | null;
  }>;
}> {
  // 按 (评估主体, 维度) 取最新一次评分（同时兼容 stakeholder 维度与 scope/全局综合评估）
  const r = await deps.db.query(
    `SELECT DISTINCT ON (
              COALESCE(h.name, s.name, '全局综合'),
              rs.dimension
            )
            COALESCE(h.name, s.name, '全局综合') AS stakeholder_name,
            COALESCE(h.kind, CASE WHEN s.id IS NOT NULL THEN '项目/业务线' ELSE '全局评估' END) AS kind,
            rs.dimension,
            rs.score::float AS score,
            rs.evidence_text,
            rs.computed_at
       FROM ceo_rubric_scores rs
       LEFT JOIN ceo_stakeholders h ON h.id = rs.stakeholder_id
       LEFT JOIN mn_scopes s ON s.id = rs.scope_id
      WHERE ($1::uuid IS NULL OR rs.scope_id = $1::uuid)
        AND ${wsFilterClause(2, 'rs.workspace_id')}
      ORDER BY COALESCE(h.name, s.name, '全局综合'), rs.dimension, rs.computed_at DESC NULLS LAST`,
    [scopeId ?? null, workspaceId],
  );
  const dimSet = new Set<string>();
  const grouped = new Map<
    string,
    {
      kind: string;
      scores: Record<string, number>;
      evidence: Record<string, string>;
      latestAt: string | null;
    }
  >();
  for (const row of r.rows) {
    const key = String(row.stakeholder_name ?? '全局综合');
    const dim = String(row.dimension);
    dimSet.add(dim);
    const cur = grouped.get(key) ?? {
      kind: String(row.kind ?? '全局评估'),
      scores: {},
      evidence: {},
      latestAt: null,
    };
    cur.scores[dim] = Number(row.score);
    if (row.evidence_text) cur.evidence[dim] = String(row.evidence_text);
    const ts = row.computed_at ? new Date(row.computed_at).toISOString() : null;
    if (ts && (!cur.latestAt || ts > cur.latestAt)) cur.latestAt = ts;
    grouped.set(key, cur);
  }
  const PREFERRED_ORDER = ['战略清晰', '节奏匹配', '沟通透明', '流程严谨', '回应速度'];
  const dimensions = Array.from(dimSet).sort((a, b) => {
    const ia = PREFERRED_ORDER.indexOf(a);
    const ib = PREFERRED_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
  const rows = Array.from(grouped.entries())
    .map(([stakeholderName, v]) => {
      const ss = Object.values(v.scores);
      const avg = ss.length > 0 ? ss.reduce((a, b) => a + b, 0) / ss.length : 0;
      return {
        stakeholderName,
        kind: v.kind,
        scores: v.scores,
        evidence: v.evidence,
        avg: Number(avg.toFixed(2)),
        computedAt: v.latestAt,
      };
    })
    .sort((a, b) => {
      // 最新评估在前（如 12-07 全局综合排在历史评估之前）
      if (a.computedAt && b.computedAt && a.computedAt !== b.computedAt) {
        return b.computedAt.localeCompare(a.computedAt);
      }
      if (a.computedAt && !b.computedAt) return -1;
      if (!a.computedAt && b.computedAt) return 1;
      return a.stakeholderName.localeCompare(b.stakeholderName);
    });
  return { dimensions, rows };
}

export async function getSituationDashboard(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string,
): Promise<{
  question: string;
  metric: { label: string; value: string; delta: string };
  coverage: { covered: number; total: number; missing: string[]; $kind_required: string[] };
  coveredKinds: string[];
  missingKinds: string[];
  topHeat: Array<{ name: string; kind: string; heat: number }>;
  signalCount: number;
  horizon: { near_7d: number; mid_30d: number; far_90d: number };
}> {
  const coverage = await computeCoverage(deps, workspaceId, scopeId);
  const { items: stakeholders } = await listStakeholders(deps, workspaceId, { scopeId });
  const coveredKinds = [...new Set(stakeholders.map((s) => String(s.kind)))];
  const missingKinds = STAKEHOLDER_KINDS.filter((k) => !coveredKinds.includes(k));
  const topHeat = stakeholders.slice(0, 5).map((s) => ({
    name: String(s.name),
    kind: String(s.kind),
    heat: Number(s.heat ?? 0),
  }));

  // signalCount (近 14 天外部信号 + 知识库外部信号) + horizon
  let signalCount = 0;
  try {
    const sigRes = await listSignals(deps, workspaceId, {});
    signalCount = sigRes.items.length;
  } catch { /* ignore */ }
  const horizon = await computeHorizon(deps, workspaceId, scopeId);

  return {
    question: '外面在发生什么?',
    metric: {
      label: '覆盖度',
      value: `${coverage.covered}/${coverage.total}`,
      delta: coverage.missing[0] ? `缺${coverage.missing[0]}` : '齐',
    },
    coverage: {
      ...coverage,
      $kind_required: [...REQUIRED_KINDS],
    },
    coveredKinds,
    missingKinds,
    topHeat,
    signalCount,
    horizon,
  };
}

// ─── samples-s 对齐：blindspots / observers / horizon endpoints ─────

export async function listBlindspots(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string,
): Promise<{ items: any[] }> {
  return computeBlindspots(deps, workspaceId, scopeId);
}

/**
 * GET /situation/observers — 反方观察者
 * 从 ceo_director_concerns (status='pending', raised_count>=2) 抽取，加一条假想 LP 视角
 */
export async function listObservers(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeId?: string,
): Promise<{ items: any[] }> {
  const items: any[] = [];
  try {
    const r = await deps.db.query(
      `SELECT c.id::text, c.topic, c.raised_at,
              d.id::text AS director_id, d.name AS director_name, d.role
         FROM ceo_director_concerns c
         LEFT JOIN ceo_directors d ON d.id = c.director_id
        WHERE c.status = 'pending'
          AND c.raised_count >= 2
          AND ($1::uuid IS NULL OR d.scope_id = $1::uuid)
          AND ${wsFilterClause(2, 'c.workspace_id')}
        ORDER BY c.raised_count DESC, c.raised_at DESC
        LIMIT 4`,
      [scopeId ?? null, workspaceId],
    );
    for (const row of r.rows) {
      items.push({
        id: `obs-${row.director_id ?? row.id}`,
        observer: row.director_name ?? '匿名董事',
        role: row.role ?? '董事',
        rubric_score_given: null,
        captured_at: row.raised_at,
        quote: row.topic,
        reference_assets: [],
        tone: 'warm-critical',
      });
    }
  } catch { /* ignore */ }

  // 假想 LP 视角 (LLM 角色扮演) — 始终添加，不依赖 LLM 可用
  items.push({
    id: 'obs-lp-imagined',
    observer: '假想 LP 视角',
    role: '外脑视角',
    rubric_score_given: null,
    captured_at: new Date().toISOString(),
    quote: '如果我是 LP, 我会问: 你们的尽调 SOP 是什么？对市场判断错过几次，怎么补的？下次见你时能给我一个比这次更安心的故事吗？',
    reference_assets: [],
    tone: 'neutral-investigative',
  });

  return { items };
}

/**
 * GET /situation/horizon?range=near|mid|far — 信号 + concern + brief 时间轴切片
 */
export async function getHorizon(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  range: 'near' | 'mid' | 'far',
  scopeId?: string,
): Promise<{
  $range: string;
  events: Array<{ date: string; kind: string; title: string }>;
}> {
  const days = range === 'near' ? 7 : range === 'mid' ? 30 : 90;
  const now = new Date();
  const end = new Date(now);
  end.setDate(now.getDate() + days);
  const events: Array<{ date: string; kind: string; title: string }> = [];

  try {
    const r = await deps.db.query(
      `SELECT s.captured_at AS at, s.signal_text AS title, s.sentiment, h.kind AS k
         FROM ceo_external_signals s
         LEFT JOIN ceo_stakeholders h ON h.id = s.stakeholder_id
        WHERE s.captured_at >= NOW() - INTERVAL '${days} days'
          AND ($1::uuid IS NULL OR h.scope_id = $1::uuid)
          AND ${wsFilterClause(2, 's.workspace_id')}
        ORDER BY s.captured_at
        LIMIT 30`,
      [scopeId ?? null, workspaceId],
    );
    for (const row of r.rows) {
      const sent = Number(row.sentiment ?? 0);
      events.push({
        date: row.at ? String(row.at).slice(0, 10) : '',
        kind: sent < -0.3 ? 'neg' : sent > 0.3 ? 'pos' : 'info',
        title: String(row.title ?? '').slice(0, 200),
      });
    }
  } catch { /* ignore */ }

  return {
    $range: `${now.toISOString().slice(0, 10)} ~ ${end.toISOString().slice(0, 10)}`,
    events,
  };
}

// ─── 写入端点 (Phase 1 输入接入层) ──────────────────────────

const STAKEHOLDER_KINDS_WRITE = ['customer', 'regulator', 'investor', 'press', 'partner', 'employee', 'other'];

export async function createStakeholder(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  body: {
    name?: string;
    kind?: string;
    heat?: number;
    description?: string | null;
    scopeId?: string | null;
    escalationPath?: Record<string, any>;
    metadata?: Record<string, any>;
  },
): Promise<{ ok: boolean; id?: string; error?: string }> {
  if (!body.name) return { ok: false, error: 'name required' };
  if (!body.kind || !STAKEHOLDER_KINDS_WRITE.includes(body.kind)) {
    return { ok: false, error: 'kind must be one of ' + STAKEHOLDER_KINDS_WRITE.join('|') };
  }
  if (!workspaceId) return { ok: false, error: 'workspace required for write' };
  const heat = typeof body.heat === 'number' ? Math.max(0, Math.min(1, body.heat)) : 0;
  const r = await deps.db.query(
    `INSERT INTO ceo_stakeholders (scope_id, name, kind, heat, description, escalation_path, metadata, workspace_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id::text`,
    [
      body.scopeId ?? null,
      body.name,
      body.kind,
      heat,
      body.description ?? null,
      body.escalationPath ?? {},
      body.metadata ?? {},
      workspaceId,
    ],
  );
  return { ok: true, id: r.rows[0].id };
}

export async function updateStakeholder(
  deps: CeoEngineDeps,
  id: string,
  body: {
    name?: string;
    kind?: string;
    heat?: number;
    description?: string | null;
    escalationPath?: Record<string, any>;
    metadata?: Record<string, any>;
  },
): Promise<{ ok: boolean; error?: string }> {
  const sets: string[] = [];
  const params: any[] = [];
  if (body.name !== undefined) { params.push(body.name); sets.push(`name = $${params.length}`); }
  if (body.kind !== undefined) {
    if (!STAKEHOLDER_KINDS_WRITE.includes(body.kind)) return { ok: false, error: 'invalid kind' };
    params.push(body.kind); sets.push(`kind = $${params.length}`);
  }
  if (body.heat !== undefined) {
    params.push(Math.max(0, Math.min(1, body.heat))); sets.push(`heat = $${params.length}`);
  }
  if (body.description !== undefined) { params.push(body.description); sets.push(`description = $${params.length}`); }
  if (body.escalationPath !== undefined) { params.push(body.escalationPath); sets.push(`escalation_path = $${params.length}`); }
  if (body.metadata !== undefined) { params.push(body.metadata); sets.push(`metadata = $${params.length}`); }
  if (sets.length === 0) return { ok: false, error: 'no fields to update' };
  params.push(id);
  const r = await deps.db.query(
    `UPDATE ceo_stakeholders SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING id::text`,
    params,
  );
  if (r.rows.length === 0) return { ok: false, error: 'not found' };
  return { ok: true };
}

export async function deleteStakeholder(
  deps: CeoEngineDeps,
  id: string,
): Promise<{ ok: boolean; error?: string }> {
  const r = await deps.db.query(`DELETE FROM ceo_stakeholders WHERE id = $1 RETURNING id::text`, [id]);
  if (r.rows.length === 0) return { ok: false, error: 'not found' };
  return { ok: true };
}

export async function createSignal(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  body: {
    stakeholderId?: string;
    signalText?: string;
    sourceUrl?: string | null;
    sentiment?: number | null;
    refAssetId?: string | null;
    capturedAt?: string;
    metadata?: Record<string, any>;
  },
): Promise<{ ok: boolean; id?: string; error?: string }> {
  if (!body.stakeholderId || !body.signalText) {
    return { ok: false, error: 'stakeholderId and signalText required' };
  }
  if (!workspaceId) return { ok: false, error: 'workspace required for write' };
  const sentiment = body.sentiment != null ? Math.max(-1, Math.min(1, body.sentiment)) : null;
  const captured = body.capturedAt ?? null;
  const r = await deps.db.query(
    `INSERT INTO ceo_external_signals
       (stakeholder_id, signal_text, source_url, sentiment, captured_at, ref_asset_id, metadata, workspace_id)
     VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, NOW()), $6, $7, $8)
     RETURNING id::text`,
    [
      body.stakeholderId,
      body.signalText,
      body.sourceUrl ?? null,
      sentiment,
      captured,
      body.refAssetId ?? null,
      body.metadata ?? {},
      workspaceId,
    ],
  );
  // 同步刷新 stakeholder.last_signal_at + 简单 heat 增量 (max-clamp 1.0)
  await deps.db.query(
    `UPDATE ceo_stakeholders
        SET last_signal_at = NOW(),
            heat = LEAST(1.0, heat + 0.05)
      WHERE id = $1`,
    [body.stakeholderId],
  ).catch(() => {/* 非致命: 触发 heat 刷新失败不阻塞 signal 写入 */});
  return { ok: true, id: r.rows[0].id };
}
