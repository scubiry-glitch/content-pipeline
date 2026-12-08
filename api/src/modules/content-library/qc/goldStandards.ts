// api/src/modules/content-library/qc/goldStandards.ts
// A4.7 金标准范例管理、漂移评估与质检历史趋势汇总
import type { DatabaseAdapter } from '../types.js';
import { listQcDaily } from './runner.js';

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
  series: Array<{ day: string; overall: number | null; status: string }>;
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

    if (!actual || (actualScore === null && actualTier === null)) {
      items.push({
        id: s.id,
        kind: s.kind,
        targetId: s.target_id,
        title: s.title,
        expectedScore,
        expectedTier: s.expected_tier,
        actualScore: null,
        actualTier: null,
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
  const scored = sorted.filter((d) => typeof d.overall === 'number' && Number.isFinite(d.overall));
  const latestOverall = scored.length ? scored[scored.length - 1].overall : null;
  const previousOverall = scored.length >= 2 ? scored[scored.length - 2].overall : null;
  const deltaOverall =
    latestOverall !== null && previousOverall !== null
      ? Math.round((latestOverall - previousOverall) * 100) / 100
      : null;

  let trend: QcHistorySummary['trend'] = 'na';
  if (deltaOverall !== null) {
    trend = deltaOverall >= 2 ? 'improving' : deltaOverall <= -2 ? 'regressing' : 'stable';
  } else if (latestOverall !== null) {
    trend = 'stable';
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
    series: sorted.map((d) => ({ day: d.day, overall: d.overall, status: d.status })),
  };
}

export async function listGoldStandards(db: DatabaseAdapter, workspaceId: string): Promise<GoldStandardRow[]> {
  try {
    const res = await db.query(
      `SELECT id::text, workspace_id::text, kind, target_id, title,
              expected_score::float8 AS expected_score, expected_tier, rubric_notes, tags, created_at, updated_at
       FROM content_gold_standards
       WHERE workspace_id = $1::uuid
       ORDER BY updated_at DESC, title`,
      [workspaceId],
    );
    return res.rows as GoldStandardRow[];
  } catch {
    return [];
  }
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
): Promise<GoldStandardRow> {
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

export async function deleteGoldStandard(db: DatabaseAdapter, workspaceId: string, id: string): Promise<boolean> {
  const res = await db.query(
    `DELETE FROM content_gold_standards WHERE workspace_id = $1::uuid AND id = $2::uuid RETURNING id`,
    [workspaceId, id],
  );
  return res.rows.length > 0;
}

export async function getQcHistoryReport(db: DatabaseAdapter, workspaceId: string, days = 30) {
  const [dailyRows, goldStandards] = await Promise.all([
    listQcDaily(db, workspaceId, days),
    listGoldStandards(db, workspaceId),
  ]);
  return {
    history: summarizeQcHistory(dailyRows),
    goldStandards,
  };
}
