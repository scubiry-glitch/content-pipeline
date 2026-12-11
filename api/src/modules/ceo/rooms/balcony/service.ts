// Balcony · 个人房间 service
// 周日反思 + 时间 ROI + 棱镜雷达
// R3-6: prompt 字段为空时 lazy enqueue g4-balcony-prompt LLM 任务填充

import { randomUUID } from 'node:crypto';
import { planningPeriod } from '../../planning/calendar.js';
import { fingerprint } from '../../planning/signals.js';
import type { CeoEngineDeps, PrismKind } from '../../types.js';
import { computeWeeklyRoi, computePrismScores } from './aggregator.js';
import { resolveTargetWorker } from '../../../run-routing/index.js';
import { ceoRunInsertFromClaimed } from '../../../meeting-notes/index.js';
import { wsFilterClause } from '../../shared/wsFilter.js';
import { getCeoIdentity, type CeoIdentity } from '../../shared/identity.js';

const REFLECTION_TEMPLATES: Array<{ prism: PrismKind; question: string }> = [
  { prism: 'direction', question: '你这周做的决定里，哪一个 是在承诺而非选择?' },
  { prism: 'team', question: '你有多久 没和某个关键团队成员 单独说过话了?' },
  { prism: 'self', question: '这周有 一件事，你觉得再来一次会做得不一样吗?' },
  { prism: 'board', question: '你下一次董事会能拿出的最强一句话是什么?' },
  { prism: 'coord', question: '你欠谁一个回复? 这个回复迟了多久?' },
  { prism: 'ext', question: '上一次主动发声给外部世界，是什么时候?' },
];

const VALID_PRISMS = new Set<PrismKind>(['direction', 'board', 'coord', 'team', 'ext', 'self']);
const VALID_MOODS = new Set(['clear', 'tense', 'tired', 'grateful', 'restless', 'focused']);

function thisWeekStart(nowIso?: string): string {
  return planningPeriod(nowIso ?? new Date().toISOString()).weekStart;
}

export async function listReflections(
  deps: CeoEngineDeps,
  filter: { userId?: string; weekStart?: string; workspaceId?: string | null },
): Promise<{ items: any[]; weekStart: string }> {
  const userId = filter.userId ?? 'system';
  const weekStart = filter.weekStart ?? thisWeekStart();
  const wsId = filter.workspaceId ?? null;
  const read = () => deps.db.query(
    `SELECT id::text, user_id, week_start::text, prism_id, question, prompt, user_answer, mood, answered_at,
            (SELECT r.id FROM mn_runs r WHERE r.workspace_id=f.workspace_id AND r.module='ceo' AND r.axis='balcony-prompt'
              AND r.id::text=f.generated_run_id AND r.state IN ('running','queued') LIMIT 1) AS run_id,
            (SELECT coalesce(r.error_message,r.metadata#>>'{ceoResult,message}') FROM mn_runs r
              WHERE r.id::text=f.generated_run_id AND r.workspace_id=f.workspace_id) AS run_message
       FROM ceo_balcony_reflections f WHERE user_id=$1 AND week_start=$2 AND ($3::uuid IS NULL OR workspace_id=$3)
       ORDER BY prism_id`, [userId, weekStart, wsId]);
  const first = await read();
  if (first.rows.length || !wsId) return { items: first.rows, weekStart };
  const start = weekOfYear(weekStart) % REFLECTION_TEMPLATES.length;
  for (let i = 0; i < 3; i++) {
    const t = REFLECTION_TEMPLATES[(start+i) % REFLECTION_TEMPLATES.length];
    const inserted = await deps.db.query(
      `INSERT INTO ceo_balcony_reflections(user_id,week_start,prism_id,question,workspace_id)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT (workspace_id,user_id,week_start,prism_id) DO NOTHING RETURNING id`,
      [userId, weekStart, t.prism, t.question, wsId]);
    if (inserted.rows.length && deps.llm?.isAvailable()) await enqueueReflectionPrompt(deps, wsId, inserted.rows[0].id);
  }
  return { items: (await read()).rows, weekStart };
}

export async function enqueueReflectionPrompt(deps: CeoEngineDeps, ws: string, id: string) {
  const worker = await resolveTargetWorker(deps.db, { module: 'ceo', axis: 'balcony-prompt', scopeId: null, model: null, workerHint: null });
  const existing = await deps.db.query(
    `SELECT f.generated_run_id,r.state FROM ceo_balcony_reflections f LEFT JOIN mn_runs r
         ON r.id::text=f.generated_run_id AND r.workspace_id=f.workspace_id
       WHERE f.id=$1::uuid AND f.workspace_id=$2`, [id, ws]);
  if (!existing.rows.length) return { ok: false, error: '找不到本工作区的反思记录' };
  const previous = existing.rows[0];
  if (previous.state === 'queued' || previous.state === 'running') return { ok: true, runId: previous.generated_run_id };
  const runId = randomUUID();
  const inserted = await deps.db.query(
    `WITH claimed AS (
       UPDATE ceo_balcony_reflections SET generated_run_id=$4::text WHERE id=$1::uuid AND workspace_id=$2::uuid
         AND generated_run_id IS NOT DISTINCT FROM $5::text RETURNING *
     ) ${ceoRunInsertFromClaimed({ scopeKindExpr: `'library'`, scopeIdExpr: 'NULL',
       metadataExpr: `jsonb_build_object('reflectionId',id,'weekStart',week_start,'userId',user_id,'prismId',prism_id)` }, 'balcony-prompt', '$4', '$3')}`, [id, ws, worker, runId, previous.generated_run_id]);
  const row = inserted.rows[0] ?? (await deps.db.query(
    'SELECT generated_run_id AS id FROM ceo_balcony_reflections WHERE id=$1::uuid AND workspace_id=$2', [id, ws])).rows[0];
  return row ? { ok: true, runId: row.id } : { ok: false, error: '找不到本工作区的反思记录' };
}

function weekOfYear(weekStart: string): number {
  const d = new Date(weekStart);
  const start = new Date(d.getFullYear(), 0, 1);
  const diffMs = d.getTime() - start.getTime();
  return Math.floor(diffMs / (7 * 24 * 60 * 60 * 1000));
}

export async function upsertReflection(
  deps: CeoEngineDeps,
  body: {
    userId?: string;
    weekStart?: string;
    prismId?: PrismKind;
    question?: string;
    userAnswer?: string | null;
    mood?: string | null;
    skipped?: boolean;
    promoteToAgenda?: boolean;
    commitmentTitle?: string | null;
    workspaceId?: string | null;
  },
): Promise<{ ok: boolean; id?: string; skipped?: boolean; promotedSourceKey?: string | null; error?: string }> {
  const userId = body.userId ?? 'system';
  const weekStart = body.weekStart ?? thisWeekStart();
  const wsId = body.workspaceId ?? null;
  const prismId: PrismKind = body.prismId && VALID_PRISMS.has(body.prismId) ? body.prismId : 'self';
  const skipped = body.skipped === true;
  const answer = skipped ? '' : (body.userAnswer ?? '').trim();
  if (!skipped && !answer) {
    return { ok: false, error: '请写下一段反思内容，或选择先跳过' };
  }
  const mood = body.mood && VALID_MOODS.has(body.mood) ? body.mood : null;
  const question = (body.question ?? '').trim() || '本周阳台反思';

  // 若无工作区且表有 NOT NULL 约束，兜底回退 Default 工作区（仅当单工作区或 admin 调用）
  const r = await deps.db.query(
    `INSERT INTO ceo_balcony_reflections
       (user_id, week_start, prism_id, question, user_answer, mood, answered_at, workspace_id)
     VALUES ($1, $2::date, $3, $4, $5, $6, NOW(), $7::uuid)
     ON CONFLICT (workspace_id, user_id, week_start, prism_id) DO UPDATE
       SET question = COALESCE(NULLIF(EXCLUDED.question, ''), ceo_balcony_reflections.question),
           user_answer = EXCLUDED.user_answer,
           mood = EXCLUDED.mood,
           answered_at = NOW(),
           workspace_id = COALESCE(EXCLUDED.workspace_id, ceo_balcony_reflections.workspace_id)
     RETURNING id::text`,
    [userId, weekStart, prismId, question, answer, mood, wsId],
  );
  if (r.rows.length === 0) return { ok: false, error: '保存反思失败' };

  let promotedSourceKey: string | null = null;
  if (!skipped && body.promoteToAgenda && wsId) {
    const title = (body.commitmentTitle ?? '').trim() || answer.slice(0, 120);
    if (title) {
      const sourceKey = `manual:${randomUUID()}`;
      const basisVersion = fingerprint([sourceKey, title]);
      const nextStep = question ? `来自阳台反思：${question.slice(0, 140)}` : '来自阳台本周反思';
      await deps.db.query(
        `INSERT INTO ceo_planning_items
           (workspace_id, week_start, source_key, title, state, owner, review_on, next_step, basis_version, confidentiality, scope_id)
         VALUES ($1::uuid, $2::date, $3, $4, 'planned', NULL, NULL, $5, $6, 'internal', NULL)
         ON CONFLICT (workspace_id, source_key, week_start) DO NOTHING`,
        [wsId, weekStart, sourceKey, title.slice(0, 300), nextStep, basisVersion],
      );
      promotedSourceKey = sourceKey;
    }
  }

  return { ok: true, id: r.rows[0].id, skipped, promotedSourceKey };
}

export async function getTimeRoi(
  deps: CeoEngineDeps,
  filter: { userId?: string; weekStart?: string; workspaceId?: string | null },
): Promise<any> {
  const userId = filter.userId ?? 'system';
  const weekStart = filter.weekStart ?? thisWeekStart();
  const wsId = filter.workspaceId ?? null;
  const r = await deps.db.query(
    `SELECT id::text, user_id, week_start, total_hours, deep_focus_hours,
            meeting_hours, target_focus_hours, weekly_roi
       FROM ceo_time_roi
      WHERE user_id = $1 AND week_start = $2
        AND ($3::uuid IS NULL OR workspace_id = $3 OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
      LIMIT 1`,
    [userId, weekStart, wsId],
  );
  if (r.rows.length > 0) return r.rows[0];
  // 兜底：当前周占位
  return {
    user_id: userId,
    week_start: weekStart,
    total_hours: 0,
    deep_focus_hours: 0,
    meeting_hours: 0,
    target_focus_hours: 0,
    weekly_roi: null,
  };
}

const MOOD_ENUM = ['clear', 'focused', 'grateful', 'tense', 'restless', 'tired'] as const;

export async function getBalconyDashboard(
  deps: CeoEngineDeps,
  userId?: string,
  workspaceId?: string | null,
): Promise<{
  question: string;
  metric: { label: string; value: string; delta: string };
  weeklyRoi: number | null;
  prismScores: Record<PrismKind, number>;
  weakest: { prism: PrismKind; score: number };
  strongest: { prism: PrismKind; score: number };
  moodEnum: readonly string[];
  identity: CeoIdentity;
  thisWeekReflection: {
    weekStart: string;
    status: 'pending' | 'answered' | 'skipped';
    question: string | null;
    userAnswer: string | null;
    mood: string | null;
    answeredAt: string | null;
  };
}> {
  const weekStart = thisWeekStart();
  const uid = userId ?? 'system';
  const [weeklyRoi, prismScores, identity, latestRef] = await Promise.all([
    computeWeeklyRoi(deps, userId, workspaceId),
    computePrismScores(deps, workspaceId),
    getCeoIdentity(deps.db, workspaceId ?? null),
    deps.db
      .query(
        `SELECT question, user_answer, mood, answered_at
           FROM ceo_balcony_reflections
          WHERE user_id = $1 AND week_start = $2::date
            AND answered_at IS NOT NULL
            AND ($3::uuid IS NULL OR workspace_id = $3 OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
          ORDER BY answered_at DESC
          LIMIT 1`,
        [uid, weekStart, workspaceId ?? null],
      )
      .then((r) => r.rows[0] ?? null)
      .catch(() => null),
  ]);

  // self 维度对应已隐藏的时间 ROI（可能 > 1），比较最强/最弱维度时仅比较 5 个在用棱镜维度
  const activePrisms: PrismKind[] = ['direction', 'board', 'coord', 'team', 'ext'];
  const entries = activePrisms.map((p) => [p, Math.max(0, Math.min(1, prismScores[p] ?? 0))] as [PrismKind, number]);
  entries.sort((a, b) => a[1] - b[1]);
  const weakest = { prism: entries[0]?.[0] ?? 'direction', score: entries[0]?.[1] ?? 0 };
  const strongest = {
    prism: entries[entries.length - 1]?.[0] ?? 'coord',
    score: entries[entries.length - 1]?.[1] ?? 0,
  };

  const ansText = typeof latestRef?.user_answer === 'string' ? latestRef.user_answer.trim() : '';
  const refStatus: 'pending' | 'answered' | 'skipped' = !latestRef
    ? 'pending'
    : ansText.length > 0
      ? 'answered'
      : 'skipped';

  return {
    question: '我还是我想成为的那个 CEO 吗?',
    metric: { label: '本周 ROI', value: weeklyRoi == null ? '—' : weeklyRoi.toFixed(2), delta: '本周' },
    weeklyRoi,
    prismScores,
    weakest,
    strongest,
    moodEnum: MOOD_ENUM,
    identity,
    thisWeekReflection: {
      weekStart,
      status: refStatus,
      question: latestRef?.question ?? null,
      userAnswer: ansText || null,
      mood: latestRef?.mood ?? null,
      answeredAt: latestRef?.answered_at ? new Date(latestRef.answered_at).toISOString() : null,
    },
  };
}

// ─── samples-s 对齐：5 个新 endpoint ────────────────────────────

/**
 * GET /balcony/roi-trend?weeks=8 — 8 周 weekly_roi 时序 + 当周 metrics
 */
export async function getRoiTrend(
  deps: CeoEngineDeps,
  filter: { userId?: string; weeks?: number; workspaceId?: string | null },
): Promise<{
  weekStart: string;
  metrics: {
    weekly_roi: { value: number; delta: string };
    deep_focus_hours: { value: number; target: number; delta: string };
    meeting_hours: { value: number; vs_last_week: number };
    high_roi_block_h: { value: number };
  };
  trend_8w: Array<{ weekStart: string; weekly_roi: number }>;
}> {
  const userId = filter.userId ?? 'system';
  const weeks = filter.weeks ?? 8;
  const wsId = filter.workspaceId ?? null;
  const r = await deps.db.query(
    `SELECT week_start::text AS week_start, weekly_roi, deep_focus_hours,
            meeting_hours, target_focus_hours
       FROM ceo_time_roi
      WHERE user_id = $1
        AND ($3::uuid IS NULL OR workspace_id = $3 OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
      ORDER BY week_start DESC
      LIMIT $2`,
    [userId, weeks, wsId],
  );
  const rows = r.rows.reverse(); // 旧 → 新
  const cur = rows[rows.length - 1];
  const prev = rows[rows.length - 2];

  const weekStart = cur?.week_start ? String(cur.week_start).slice(0, 10) : new Date().toISOString().slice(0, 10);
  const curRoi = Number(cur?.weekly_roi ?? 0);
  const prevRoi = prev?.weekly_roi != null ? Number(prev.weekly_roi) : null;
  const roiDelta = prevRoi != null ? `${curRoi - prevRoi >= 0 ? '+' : ''}${(curRoi - prevRoi).toFixed(2)}` : '—';

  const deep = Number(cur?.deep_focus_hours ?? 0);
  const target = Number(cur?.target_focus_hours ?? 18);
  const meet = Number(cur?.meeting_hours ?? 0);
  const meetPrev = Number(prev?.meeting_hours ?? 0);

  return {
    weekStart,
    metrics: {
      weekly_roi: { value: Number(curRoi.toFixed(3)), delta: roiDelta },
      deep_focus_hours: {
        value: deep,
        target,
        delta: deep < target ? `差 ${(target - deep).toFixed(1)}h` : `+${(deep - target).toFixed(1)}h`,
      },
      meeting_hours: { value: meet, vs_last_week: Number((meet - meetPrev).toFixed(1)) },
      high_roi_block_h: { value: deep },
    },
    trend_8w: rows.map((row) => ({
      weekStart: String(row.week_start).slice(0, 10),
      weekly_roi: Number(row.weekly_roi ?? 0),
    })),
  };
}

/**
 * GET /balcony/reflections-history?weeks=12 — 反思赴约率
 */
export async function getReflectionsHistory(
  deps: CeoEngineDeps,
  filter: { userId?: string; weeks?: number; workspaceId?: string | null },
): Promise<{
  items: Array<{ weekStart: string; total: number; answered: number; rate: number }>;
  recentAnswers: Array<{ weekStart: string; question: string; userAnswer: string; mood: string | null; answeredAt: string | null }>;
  summary: { total_weeks: number; answered_weeks: number; avg_rate: number };
}> {
  const userId = filter.userId ?? 'system';
  const weeks = filter.weeks ?? 12;
  const wsId = filter.workspaceId ?? null;
  const [r, recent] = await Promise.all([
    deps.db.query(
      `SELECT week_start::text AS week_start,
              COUNT(*)::int AS total,
              SUM(CASE WHEN user_answer IS NOT NULL AND trim(user_answer) <> '' THEN 1 ELSE 0 END)::int AS answered
         FROM ceo_balcony_reflections
        WHERE user_id = $1
          AND week_start > (NOW()::date - ($2::int * 7) * INTERVAL '1 day')
          AND ($3::uuid IS NULL OR workspace_id = $3 OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
        GROUP BY week_start
        ORDER BY week_start`,
      [userId, weeks, wsId],
    ),
    deps.db.query(
      `SELECT week_start::text AS week_start, question, user_answer, mood, answered_at
         FROM ceo_balcony_reflections
        WHERE user_id = $1
          AND user_answer IS NOT NULL AND trim(user_answer) <> ''
          AND ($2::uuid IS NULL OR workspace_id = $2 OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
        ORDER BY week_start DESC, answered_at DESC NULLS LAST
        LIMIT 8`,
      [userId, wsId],
    ).catch(() => ({ rows: [] as any[] })),
  ]);
  const items = r.rows.map((row) => {
    const total = Number(row.total);
    const answered = Number(row.answered);
    const rate = total > 0 ? Number((answered / total).toFixed(2)) : 0;
    return { weekStart: String(row.week_start).slice(0, 10), total, answered, rate };
  });
  const recentAnswers = recent.rows.map((row: any) => ({
    weekStart: String(row.week_start).slice(0, 10),
    question: String(row.question ?? ''),
    userAnswer: String(row.user_answer ?? ''),
    mood: row.mood ?? null,
    answeredAt: row.answered_at ? new Date(row.answered_at).toISOString() : null,
  }));
  const total_weeks = items.length;
  const answered_weeks = items.filter((x) => x.answered > 0).length;
  const avg_rate =
    total_weeks > 0
      ? Number((items.reduce((s, x) => s + x.rate, 0) / total_weeks).toFixed(2))
      : 0;
  return { items, recentAnswers, summary: { total_weeks, answered_weeks, avg_rate } };
}

/**
 * GET /balcony/silence-signals?days=30 — mn_silence_signals
 */
export async function getSilenceSignals(
  deps: CeoEngineDeps,
  filter: { days?: number; workspaceId?: string | null },
): Promise<{ items: any[] }> {
  const days = filter.days ?? 30;
  const wsId = filter.workspaceId ?? null;
  try {
    // P6.16：阳台是个人反思空间，只列「我」的异常沉默（别人的沉默属于团队房间）；未绑定「我是谁」时不列
    const identity = await getCeoIdentity(deps.db, wsId);
    if (!identity.selfPersonId) return { items: [] };
    const r = await deps.db.query(
      `SELECT DISTINCT ON (s.meeting_id) s.id::text, s.meeting_id::text, s.person_id::text,
              s.topic_id, s.state, s.anomaly_score, s.computed_at,
              p.canonical_name AS person_name,
              m.title AS meeting_title, m.meeting_date::date::text AS meeting_day
         FROM mn_silence_signals s
         LEFT JOIN mn_people p ON p.id = s.person_id
         LEFT JOIN v_mn_meeting m ON m.id::text = s.meeting_id::text
        WHERE s.state = 'abnormal_silence'
          AND s.computed_at > NOW() - ($1::int * INTERVAL '1 day')
          AND ${wsFilterClause(2, 's.workspace_id')}
          AND s.person_id::text = $3
        ORDER BY s.meeting_id, s.anomaly_score DESC`,
      [days, wsId, identity.selfPersonId],
    );
    r.rows.sort((a, b) => Number(b.anomaly_score ?? 0) - Number(a.anomaly_score ?? 0));
    r.rows.splice(5);
    return {
      items: r.rows.map((row) => ({
        id: String(row.id),
        date: row.meeting_day ?? (row.computed_at ? String(row.computed_at).slice(0, 10) : null),
        person_name: row.person_name ?? '匿名',
        person_id: row.person_id ?? null,
        duration_sec: 0,
        context: `${row.meeting_title ? `「${String(row.meeting_title).slice(0, 40)}」` : '会议'}${row.topic_id ? ` · 话题 ${String(row.topic_id).slice(0, 40)}` : ''} · 异常分 ${Math.round(Number(row.anomaly_score ?? 0))}`,
        is_long: Number(row.anomaly_score ?? 0) >= 80,
        tag: '异常沉默',
        linked_meeting_id: row.meeting_id ?? null,
      })),
    };
  } catch {
    return { items: [] };
  }
}

/**
 * GET /balcony/echos?weeks=6 — 决策回声轨迹
 */
export async function getEchos(
  deps: CeoEngineDeps,
  filter: { weeks?: number; workspaceId?: string | null },
): Promise<{ items: any[] }> {
  const weeks = filter.weeks ?? 6;
  const wsId = filter.workspaceId ?? null;
  try {
    const r = await deps.db.query(
      `SELECT e.id::text, e.line_id::text, e.hypothesis_text, e.fact_text, e.fate,
              e.updated_at, l.name AS line_name
         FROM ceo_strategic_echos e
         LEFT JOIN ceo_strategic_lines l ON l.id = e.line_id
        WHERE e.updated_at > NOW() - ($1::int * 7) * INTERVAL '1 day'
          AND ${wsFilterClause(2, 'e.workspace_id')}
        ORDER BY e.updated_at DESC
        LIMIT 8`,
      [weeks, wsId],
    );
    return {
      items: r.rows.map((row) => {
        const polarity =
          row.fate === 'confirm' ? 'positive' : row.fate === 'refute' ? 'negative' : 'neutral_warn';
        return {
          decision_date: row.updated_at ? String(row.updated_at).slice(0, 10) : null,
          decision: row.line_name ?? '未命名战略线',
          assumption_at_decision: row.hypothesis_text ?? '',
          fact_now: row.fact_text ?? '',
          echo_polarity: polarity,
          echo_label: row.fate === 'confirm' ? '回声正向' : row.fate === 'refute' ? '反方回响' : '待验证',
          linked_compass_echo_id: String(row.id),
        };
      }),
    };
  } catch {
    return { items: [] };
  }
}

/**
 * GET /balcony/self-promises — 自我承诺 vs 兑现
 * 把 ceo_balcony_reflections 含 user_answer 的记录按 keep/partial/broken 分类
 */
/**
 * 自我承诺 vs 兑现：读规划台本人议程（ceo_planning_items，近 4 周）。
 * done → 已兑现；本周未完成 → 进行中；往周未完成 → 未兑现。兑现率只算往周（已到期）的事项。
 * （原实现按反思心情猜测兑现，已废弃）
 */
export async function getSelfPromises(
  deps: CeoEngineDeps,
  filter: { userId?: string; workspaceId?: string | null; nowIso?: string },
): Promise<{
  items: Array<{
    id: string;
    type: '已兑现' | '进行中' | '未兑现';
    tick: 'kept' | 'partial' | 'broken';
    what: string;
    evidence: string;
    linked_reflection_ids: string[];
  }>;
  summary: { kept_count: number; partial_count: number; broken_count: number; kept_rate: number };
}> {
  const wsId = filter.workspaceId ?? null;
  const { weekStart } = planningPeriod(filter.nowIso ?? new Date().toISOString());
  const r = await deps.db.query(
    `SELECT source_key, title, state, week_start::text AS week_start, owner, review_on::text AS review_on
       FROM ceo_planning_items
      WHERE week_start >= ($2::date - INTERVAL '21 days')
        AND ($1::uuid IS NULL OR workspace_id = $1 OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
      ORDER BY week_start DESC, source_key DESC
      LIMIT 30`,
    [wsId, weekStart],
  );
  const items = r.rows.map((row: any) => {
    const ws = String(row.week_start ?? '').slice(0, 10);
    const done = row.state === 'done';
    const current = ws >= weekStart;
    const tick: 'kept' | 'partial' | 'broken' = done ? 'kept' : current ? 'partial' : 'broken';
    const type = done ? '已兑现' : current ? '进行中' : '未兑现';
    const how = row.state === 'delegated'
      ? `交办给 ${row.owner ?? '—'}${row.review_on ? ` · ${String(row.review_on).slice(5, 10)} 回看` : ''}`
      : done ? '已办结' : '本人推进';
    return {
      id: `pi-${row.source_key ?? row.id ?? ''}`,
      type: type as '已兑现' | '进行中' | '未兑现',
      tick,
      what: String(row.title ?? '').slice(0, 80),
      evidence: `${ws} 周 · ${how}`,
      linked_reflection_ids: [] as string[],
    };
  });
  const kept_count = items.filter((x) => x.tick === 'kept').length;
  const partial_count = items.filter((x) => x.tick === 'partial').length;
  const broken_count = items.filter((x) => x.tick === 'broken').length;
  // 兑现率 = 已兑现 /（已兑现 + 未兑现），本周进行中的不计入
  const maturedTotal = kept_count + broken_count;
  return {
    items,
    summary: {
      kept_count,
      partial_count,
      broken_count,
      kept_rate: maturedTotal > 0 ? Number((kept_count / maturedTotal).toFixed(2)) : 0,
    },
  };
}
