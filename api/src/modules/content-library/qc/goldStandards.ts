import { qcTimeZone } from '../../../config/qualityCheck.js';
// api/src/modules/content-library/qc/goldStandards.ts
// A4.7 金标准范例管理、漂移评估与质检历史趋势汇总
import type { DatabaseAdapter } from '../types.js';
import { readStorylineDiagnostics } from '../storylines/diagnosticRepository.js';
import { goldRubric } from './goldRubric.js';
import type { QcResult } from './dimensions.js';

export type GoldStandardKind = 'storyline' | 'document' | 'synthesis';

export interface GoldStandardRow {
  id: string;
  workspace_id: string;
  kind: GoldStandardKind;
  target_id: string;
  title: string;
  expected_score: number | null;
  expected_tier: 'high' | 'mid' | 'low' | null;
  rubric_notes: string | null;
  tags: string[];
  created_at: string;
  updated_at: string;
}

export interface GoldStandardEvalItem {
  id: string;
  kind: GoldStandardKind;
  targetId: string;
  title: string;
  expectedScore: number | null;
  expectedTier: string | null;
  actualScore: number | null;
  actualTier: string | null;
  delta: number | null;
  passed: boolean | null;
}

export interface GoldStandardEvalReport {
  total: number;
  evaluated: number;
  matched: number;
  driftCount: number;
  passRate: number | null;
  items: GoldStandardEvalItem[];
}

export interface QcHistorySummary {
  windowDays: number;
  latestOverall: number | null;
  previousOverall: number | null;
  deltaOverall: number | null;
  trend: 'improving' | 'stable' | 'regressing' | 'na';
  okDays: number;
  warnDays: number;
  failDays: number;
  series: Array<{ day: string; overall: number | null; status: string; delta: number | null }>;
}

export function evaluateGoldStandards(
  standards: readonly GoldStandardRow[],
  actuals: ReadonlyMap<string, { score5: number | null; tier: string | null }>,
  tolerance = 0.75,
): GoldStandardEvalReport {
  const items: GoldStandardEvalItem[] = [];
  let evaluated = 0;
  let matched = 0;
  let driftCount = 0;

  for (const s of standards) {
    const actual = actuals.get(`${s.kind}:${s.target_id}`);
    const expectedScore = s.expected_score !== null ? Number(s.expected_score) : null;
    const actualScore = actual?.score5 ?? null;
    const actualTier = actual?.tier ?? null;

    if (
      !actual ||
      (expectedScore === null && !s.expected_tier) ||
      (expectedScore !== null && actualScore === null) ||
      (s.expected_tier && actualTier === null)
    ) {
      items.push({
        id: s.id,
        kind: s.kind,
        targetId: s.target_id,
        title: s.title,
        expectedScore,
        expectedTier: s.expected_tier,
        actualScore,
        actualTier,
        delta: null,
        passed: null,
      });
      continue;
    }

    evaluated++;
    const delta =
      expectedScore !== null && actualScore !== null
        ? Math.round((actualScore - expectedScore) * 100) / 100
        : null;
    const scoreOk = delta === null ? true : Math.abs(delta) <= tolerance;
    const tierOk = !s.expected_tier || !actualTier ? true : s.expected_tier === actualTier;
    const passed = scoreOk && tierOk;

    if (passed) matched++;
    else driftCount++;

    items.push({
      id: s.id,
      kind: s.kind,
      targetId: s.target_id,
      title: s.title,
      expectedScore,
      expectedTier: s.expected_tier,
      actualScore,
      actualTier,
      delta,
      passed,
    });
  }

  return {
    total: standards.length,
    evaluated,
    matched,
    driftCount,
    passRate: evaluated > 0 ? Math.round((matched / evaluated) * 1000) / 1000 : null,
    items,
  };
}

export function summarizeQcHistory(
  days: ReadonlyArray<{ day: string; overall: number | null; status: string }>,
): QcHistorySummary {
  const sorted = [...days].sort((a, b) => a.day.localeCompare(b.day));
  let prior: number | null = null;
  const series = sorted.map((d) => {
    const valid = typeof d.overall === 'number' && Number.isFinite(d.overall);
    const overall = valid ? d.overall : null;
    const delta = prior !== null && overall !== null ? Math.round((overall - prior) * 100) / 100 : null;
    if (overall !== null) prior = overall;
    return { day: d.day, overall, status: d.status, delta };
  });
  const scored = series.filter((d) => d.overall !== null);
  const latestOverall = scored.length ? scored[scored.length - 1].overall : null;
  const previousOverall = scored.length >= 2 ? scored[scored.length - 2].overall : null;
  const deltaOverall = scored.at(-1)?.delta ?? null;

  let trend: QcHistorySummary['trend'] = 'na';
  if (deltaOverall !== null) {
    trend = deltaOverall >= 2 ? 'improving' : deltaOverall <= -2 ? 'regressing' : 'stable';
  }

  return {
    windowDays: sorted.length,
    latestOverall,
    previousOverall,
    deltaOverall,
    trend,
    okDays: sorted.filter((d) => d.status === 'ok').length,
    warnDays: sorted.filter((d) => d.status === 'warn').length,
    failDays: sorted.filter((d) => d.status === 'fail').length,
    series,
  };
}

async function loadWorkspaceStandards(db: DatabaseAdapter, workspaceId: string): Promise<GoldStandardRow[]> {
  if (!(await goldStandardsReady(db))) return [];
  const res = await db.query(
    `SELECT id::text, workspace_id::text, kind, target_id, title,
              expected_score::float8 AS expected_score, expected_tier, rubric_notes, tags, created_at, updated_at
       FROM content_gold_standards
       WHERE workspace_id = $1::uuid
       ORDER BY updated_at DESC, title`,
    [workspaceId],
  );
  return res.rows.map((row) => ({
    ...row,
    tags: Array.isArray(row.tags) ? row.tags.filter((t: unknown) => typeof t === 'string') : [],
  })) as GoldStandardRow[];
}

export async function goldStandardsReady(db: DatabaseAdapter) {
  return !!(await db.query("SELECT to_regclass('content_gold_standards') AS name")).rows[0].name;
}

export async function upsertGoldStandard(
  db: DatabaseAdapter,
  workspaceId: string,
  input: {
    kind: GoldStandardKind;
    targetId: string;
    title: string;
    expectedScore?: number | null;
    expectedTier?: 'high' | 'mid' | 'low' | null;
    rubricNotes?: string | null;
    tags?: string[];
    createdBy?: string | null;
  },
): Promise<GoldStandardRow | undefined> {
  if (!(await goldStandardsReady(db))) throw Object.assign(new Error('金标准表待迁移'), { statusCode: 409 });
  if (
    !(await goldTargetObservations(db, workspaceId, [{ kind: input.kind, target_id: input.targetId.trim() }]))
      .size
  )
    return;
  const res = await db.query(
    `INSERT INTO content_gold_standards (
       workspace_id, kind, target_id, title, expected_score, expected_tier, rubric_notes, tags, created_by, updated_at
     ) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, NOW())
     ON CONFLICT (workspace_id, kind, target_id) DO UPDATE SET
       title = EXCLUDED.title,
       expected_score = EXCLUDED.expected_score,
       expected_tier = EXCLUDED.expected_tier,
       rubric_notes = EXCLUDED.rubric_notes,
       tags = EXCLUDED.tags,
       updated_at = NOW()
     RETURNING id::text, workspace_id::text, kind, target_id, title,
               expected_score::float8 AS expected_score, expected_tier, rubric_notes, tags, created_at, updated_at`,
    [
      workspaceId,
      input.kind,
      input.targetId.trim(),
      input.title.trim(),
      input.expectedScore ?? null,
      input.expectedTier ?? null,
      input.rubricNotes ?? null,
      JSON.stringify(input.tags ?? []),
      input.createdBy ?? null,
    ],
  );
  return res.rows[0] as GoldStandardRow;
}

export async function deleteGoldStandard(
  db: DatabaseAdapter,
  workspaceId: string,
  id: string,
): Promise<boolean> {
  if (!(await goldStandardsReady(db))) throw Object.assign(new Error('金标准表待迁移'), { statusCode: 409 });
  const res = await db.query(
    `DELETE FROM content_gold_standards WHERE workspace_id = $1::uuid AND id = $2::uuid RETURNING id`,
    [workspaceId, id],
  );
  return res.rows.length > 0;
}

type Target = { kind: GoldStandardKind; target_id: string };
type Observation = { score5: number | null; tier: string | null };

export async function goldTargetObservations(db: DatabaseAdapter, ws: string, targets: readonly Target[]) {
  const observations = new Map<string, Observation>();
  const documents = targets.filter((t) => t.kind === 'document').map((t) => t.target_id);
  if (documents.length) {
    const { rows } = await db.query(
      `SELECT a.id,a.signal_tier AS tier,a.metadata->'qualityReview'->'score' AS reviewed,
      a.metadata->'archive'->'signalScore' AS archived FROM assets a
      JOIN content_document_candidates c ON (a.workspace_id,a.id)=(c.workspace_id,c.asset_id)
      WHERE c.workspace_id=$1 AND a.id=ANY($2::text[]) AND c.facts_state='cited' AND a.confidentiality='public'
        AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE`,
      [ws, documents],
    );
    for (const row of rows) {
      const score = row.reviewed?.score5 ?? row.archived;
      const tier = row.reviewed?.tier ?? row.tier;
      observations.set('document:' + row.id, {
        score5: typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 5 ? score : null,
        tier: tier === 'medium' ? 'mid' : ['high', 'mid', 'low'].includes(tier) ? tier : null,
      });
    }
  }
  if (targets.some((t) => t.kind !== 'document')) {
    const { lines } = await readStorylineDiagnostics(db, ws, null);
    const byKey = new Map(lines.map((l) => [l.key, l]));
    for (const target of targets) {
      const line = byKey.get(target.target_id);
      if (target.kind !== 'document' && line)
        observations.set(
          target.kind + ':' + target.target_id,
          target.kind === 'synthesis' || !line.signal.count
            ? { score5: null, tier: null }
            : { score5: line.signal.score5, tier: line.signal.tier },
        );
    }
  }
  return observations;
}

export async function goldReport(db: DatabaseAdapter, ws: string) {
  const standards = await loadWorkspaceStandards(db, ws);
  const actuals = await goldTargetObservations(db, ws, standards);
  // Recheck visibility on every read, including notes and titles saved when a document was public.
  const visible = standards.filter((s) => actuals.has(s.kind + ':' + s.target_id));
  return { goldStandards: visible, evaluation: evaluateGoldStandards(visible, actuals) };
}

export async function listGoldStandards(db: DatabaseAdapter, ws: string) {
  return (await goldReport(db, ws)).goldStandards;
}

/** Calibration is recorded with the day's dimensions, separately from the operational overall score. */
export function goldSnapshot({
  goldStandards,
  evaluation,
}: Awaited<ReturnType<typeof goldReport>>): QcResult[] {
  const byId = new Map(evaluation.items.map((i) => [i.id, i]));
  return goldRubric.flatMap(({ id, name }) => {
    const group = goldStandards.filter((s) => s.tags.includes(id));
    if (!group.length) return [];
    const passes = group.map((s) => byId.get(s.id)?.passed).filter((v): v is boolean => typeof v === 'boolean');
    const matched = passes.filter(Boolean).length,
      ratio = passes.length ? matched / passes.length : null;
    return [
      {
        key: 'gold_' + id,
        label: name + '范例符合率',
        app: 'app2',
        value: ratio,
        score: ratio === null ? null : Math.round(100 * ratio),
        status: ratio === null ? 'na' : matched === passes.length ? 'ok' : 'warn',
        raw: { num: matched, den: passes.length },
      },
    ];
  });
}

export async function getQcHistoryReport(db: DatabaseAdapter, workspaceId: string, days = 30) {
  const daily = await db.query(
    `SELECT day::text,overall,status,dimensions FROM content_qc_daily
    WHERE workspace_id=$1 AND day BETWEEN (now() AT TIME ZONE $3)::date-($2::int-1) AND (now() AT TIME ZONE $3)::date ORDER BY day`,
    [workspaceId, Math.max(1, Math.min(90, days)), qcTimeZone()],
  );
  return {
    history: summarizeQcHistory(daily.rows),
    rubric: goldRubric,
    ...(await goldReport(db, workspaceId)),
    calibration: daily.rows.map((row) => ({
      day: row.day,
      dimensions: Array.isArray(row.dimensions)
        ? row.dimensions.filter((d: QcResult) => d?.key?.startsWith('gold_'))
        : [],
    })),
    editable: await goldStandardsReady(db),
  };
}
