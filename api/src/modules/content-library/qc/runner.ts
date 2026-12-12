import { qcTimeZone } from '../../../config/qualityCheck.js';
import { recordRun } from '../operations/runs.js';
import { goldReport, goldSnapshot } from './goldStandards.js';
// qc/runner.ts — 采集运行、内容及故事线指标、评分并按 (工作区, 日期) 入库（ADR-006 P5.4）
// 只读业务表；所有采集 SQL 显式按 workspace_id 过滤。同一天重复运行覆盖当天结果（幂等）。

import type { DatabaseAdapter } from '../types.js';
import { readStorylineDiagnostics } from '../storylines/diagnosticRepository.js';
import { buildCard, type QcCard, type QcRaw } from './dimensions.js';

const n = (v: unknown) => Number(v) || 0;

export async function collectQcRaw(db: DatabaseAdapter, ws: string, now: Date): Promise<Record<string, QcRaw>> {
  const nowIso = now.toISOString();
  const runs = await db.query(
    `SELECT count(*) FILTER (WHERE state = 'succeeded') AS ok,
            count(*) FILTER (WHERE state = 'failed') AS failed,
            EXTRACT(EPOCH FROM ($2::timestamptz - max(finished_at) FILTER (WHERE state = 'succeeded'))) / 3600 AS hours
       FROM mn_runs
      WHERE workspace_id = $1::uuid AND created_at > $2::timestamptz - interval '30 days' AND created_at <= $2::timestamptz`,
    [ws, nowIso],
  );
  const lastOk = await db.query(
    `SELECT EXTRACT(EPOCH FROM ($2::timestamptz - max(finished_at))) / 3600 AS hours
       FROM mn_runs WHERE workspace_id = $1::uuid AND state = 'succeeded' AND finished_at <= $2::timestamptz`,
    [ws, nowIso],
  );
  const rel = await db.query(
    `SELECT count(*) FILTER (WHERE status = 'proposed') AS proposed,
            count(*) FILTER (WHERE status = 'active') AS active,
            count(*) FILTER (WHERE status = 'active' AND evidence IS NOT NULL
                             AND evidence::text NOT IN ('null', '{}', '[]', '""')) AS with_evidence
       FROM mn_relations WHERE workspace_id = $1::uuid`,
    [ws],
  );
  const com = await db.query(
    `SELECT count(*) AS total,
            count(*) FILTER (WHERE state IN ('at_risk', 'slipped', 'done', 'cancelled')
                             OR (state = 'on_track' AND (due_at IS NULL OR due_at >= $2::timestamptz))) AS clear,
            count(*) FILTER (WHERE state IN ('on_track', 'at_risk', 'slipped') AND due_at IS NOT NULL) AS open_due,
            count(*) FILTER (WHERE state IN ('on_track', 'at_risk', 'slipped') AND due_at < $2::timestamptz) AS overdue
       FROM mn_commitments WHERE workspace_id = $1::uuid AND node_status = 'active'`,
    [ws, nowIso],
  );
  const owner = await db.query(
    `SELECT count(*) AS open, count(*) FILTER (WHERE unowned) AS unowned
       FROM v_commitment_ledger
      WHERE workspace_id = $1::uuid AND state IN ('on_track', 'at_risk', 'slipped')`,
    [ws],
  );
  const mention = await db.query(
    `SELECT count(*) AS total,
            count(*) FILTER (WHERE status = 'pending' AND created_at < $2::timestamptz - interval '14 days') AS stale
       FROM mn_unresolved_mentions WHERE workspace_id = $1::uuid`,
    [ws, nowIso],
  );
  const ceo = await db.query(
    `SELECT EXTRACT(EPOCH FROM ($2::timestamptz - COALESCE(
              (SELECT max(finished_at) FROM mn_runs
                WHERE module = 'ceo' AND workspace_id = $1::uuid AND state = 'succeeded'
                  AND finished_at <= $2::timestamptz
                  AND axis NOT IN ('g1', 'g2', 'g3', 'g4', 'g5', 'panorama-aggregate', 'warroom-sandbox')),
              (SELECT min(created_at) FROM ceo_l4_dirty
                WHERE workspace_id = $1::uuid AND (cleared_at IS NULL OR dirty_at > cleared_at))
            ))) / 3600 AS hours`,
    [ws, nowIso],
  );
  const story = await db.query(
    `SELECT count(*) AS total,
            count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM v_mn_meeting v WHERE v.id::text = m.source_id)) AS dangling
       FROM content_storyline_members m
      WHERE m.workspace_id = $1::uuid AND m.source_kind = 'meeting'`,
    [ws],
  );
  const docs = await db.query(
    `SELECT count(*) AS total,
            count(*) FILTER (WHERE EXISTS (SELECT 1 FROM content_facts f WHERE f.asset_id = a.id AND f.is_current IS NOT FALSE)) AS structured
       FROM assets a
      WHERE a.workspace_id = $1::uuid AND a.is_deleted IS NOT TRUE
        AND NOT EXISTS (SELECT 1 FROM v_mn_meeting v WHERE v.id::text = a.id)`,
    [ws],
  );
  const { qc: storylines } = await readStorylineDiagnostics(db, ws, null, now);
  const r = runs.rows[0] ?? {};
  const h = lastOk.rows[0]?.hours;
  const x = rel.rows[0] ?? {};
  const c = com.rows[0] ?? {};
  const s = story.rows[0] ?? {};
  const d = docs.rows[0] ?? {};
  const o = owner.rows[0] ?? {};
  const m = mention.rows[0] ?? {};
  const ceoHours = ceo.rows[0]?.hours;
  return {
    run_success: { num: n(r.ok), den: n(r.ok) + n(r.failed) },
    freshness: { value: h == null ? null : Math.round(Number(h) * 10) / 10 },
    relation_backlog: { num: n(x.proposed), den: n(x.active) + n(x.proposed) },
    relation_evidence: { num: n(x.with_evidence), den: n(x.active) },
    commitment_clarity: { num: n(c.clear), den: n(c.total) },
    commitment_overdue: { num: n(c.overdue), den: n(c.open_due) },
    commitment_unowned: { num: n(o.unowned), den: n(o.open) },
    mention_backlog: { num: n(m.stale), den: n(m.total) },
    ceo_room_freshness: { value: ceoHours == null ? null : Math.round(Number(ceoHours) * 10) / 10 },
    singleton_storyline_ratio: { num: storylines.singletons, den: storylines.total },
    qualified_storyline_count: { num: storylines.qualified, den: storylines.total },
    storyline_integrity: { num: n(s.dangling), den: n(s.total) },
    document_structuring: { num: n(d.structured), den: n(d.total) },
  };
}

/** 运行日（Sydney 本地日期，与服务器时区一致）。 */
export function qcDay(now: Date, timeZone = qcTimeZone()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export async function runPipelineQcForWorkspace(db: DatabaseAdapter, ws: string, now = new Date()): Promise<QcCard & { day: string }> {
  const card = buildCard(await collectQcRaw(db, ws, now));
  card.dimensions.push(...goldSnapshot(await goldReport(db,ws)));
  const day = qcDay(now);
  await db.query(
    `INSERT INTO content_qc_daily (workspace_id, day, overall, status, dimensions, computed_at)
     VALUES ($1::uuid, $2::date, $3, $4, $5::jsonb, $6::timestamptz)
     ON CONFLICT (workspace_id, day) DO UPDATE SET
       overall = EXCLUDED.overall, status = EXCLUDED.status, dimensions = EXCLUDED.dimensions, computed_at = EXCLUDED.computed_at`,
    [ws, day, card.overall, card.status, JSON.stringify(card.dimensions), now.toISOString()],
  );
  return { ...card, day };
}

export function runRecordedQc(ws: string, now: Date, tx: NonNullable<DatabaseAdapter['withWorkspace']>) {
  return recordRun(
    ws,
    'quality_check',
    () => tx(ws, (db) => runPipelineQcForWorkspace(db, ws, now)),
    (card) => ({ dimensions: card.dimensions.length }),
    tx,
  );
}

/** 系统任务：逐个工作区运行（跨租户批处理按租户循环）。单个工作区失败不影响其他。 */
export async function runPipelineQcAll(db: DatabaseAdapter, now = new Date()) {
  const { rows } = await db.query(`SELECT id::text FROM workspaces ORDER BY id`);
  const results: Array<{ workspaceId: string; overall: number | null; status: string; error?: string }> = [];
  for (const w of rows) {
    try {
      const card = db.withWorkspace
        ? await runRecordedQc(w.id, now, db.withWorkspace.bind(db))
        : await runPipelineQcForWorkspace(db, w.id, now);
      results.push({ workspaceId: w.id, overall: card.overall, status: card.status });
    } catch (err) {
      results.push({ workspaceId: w.id, overall: null, status: 'error', error: (err as Error).message });
    }
  }
  return results;
}

export async function listQcDaily(db: DatabaseAdapter, ws: string, days = 14) {
  return (await db.query(
    `SELECT day::text AS day, overall, status, dimensions, computed_at
       FROM content_qc_daily WHERE workspace_id = $1::uuid
      ORDER BY day DESC LIMIT $2`,
    [ws, Math.min(Math.max(days, 1), 90)],
  )).rows;
}
