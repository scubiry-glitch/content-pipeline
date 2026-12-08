#!/usr/bin/env tsx
/**
 * ADR-006 P0.10 · WHY.md 成功标准基线只读测量脚本
 *
 * 严格只读（仅执行 SELECT，不修改任何数据库状态），可随时重复运行：
 *   cd api && npx tsx scripts/metrics/why-baseline.ts
 *   cd api && npx tsx scripts/metrics/why-baseline.ts --json
 *   cd api && npx tsx scripts/metrics/why-baseline.ts --sample 30 --export-sample ../03-architecture/ADR/006-p010-l2-sample.md
 *
 * 测量指标：
 *   1. 会后结构化结果可用时间：mn_runs (created_at -> finished_at) 中位数 / P90（全量 + 按 mode 拆解）
 *   2. 引文命中率：staged Stage 4 quoteHitRate（均值 / 中位数 / 样本数）
 *   3. 承诺被跟踪到明确状态的比例：mn_commitments (active) 状态分布，区分终态/非默认态与默认 on_track
 *   4. 跨会议关系（L2）总数、状态分布（含 proposed 比例）、并抽样至多 N 条（默认 30）输出人工标注表
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

interface ModeLatencyRow {
  mode: string;
  count: number;
  median_sec: number | null;
  p90_sec: number | null;
  min_sec: number | null;
  max_sec: number | null;
}

interface L2SampleRow {
  id: string;
  rel: string;
  status: string;
  confidence: number | null;
  created_by: string | null;
  src_type: string;
  src_id: string;
  dst_type: string;
  dst_id: string;
  meeting_date: string | null;
  evidence: unknown;
  src_text: string;
  dst_text: string;
}

function parseArgs(argv: string[]) {
  let json = false;
  let sampleSize = 30;
  let exportSamplePath: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') json = true;
    else if (a === '--sample' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 1) sampleSize = Math.floor(n);
    } else if (a === '--export-sample' && argv[i + 1]) {
      exportSamplePath = argv[++i];
    }
  }
  return { json, sampleSize, exportSamplePath };
}

function formatDuration(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return '—';
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m ${s}s`;
}

function formatPct(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return '—';
  return `${(ratio * 100).toFixed(1)}%`;
}

function escMd(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

const NODE_TEXT_QUERIES: Record<string, string> = {
  'mn.decision': `SELECT id::text AS id, COALESCE(title, '') AS label FROM mn_decisions WHERE id = ANY($1::uuid[])`,
  'mn.assumption': `SELECT id::text AS id, COALESCE(text, '') AS label FROM mn_assumptions WHERE id = ANY($1::uuid[])`,
  'mn.commitment': `SELECT id::text AS id, COALESCE(text, '') AS label FROM mn_commitments WHERE id = ANY($1::uuid[])`,
  'mn.question': `SELECT id::text AS id, COALESCE(text, '') AS label FROM mn_open_questions WHERE id = ANY($1::uuid[])`,
  'mn.risk': `SELECT id::text AS id, COALESCE(text, '') AS label FROM mn_risks WHERE id = ANY($1::uuid[])`,
  'mn.judgment': `SELECT id::text AS id, COALESCE(text, '') AS label FROM mn_judgments WHERE id = ANY($1::uuid[])`,
  'mn.counterfactual': `SELECT id::text AS id, '被否决方案：' || COALESCE(rejected_path, '') AS label FROM mn_counterfactuals WHERE id = ANY($1::uuid[])`,
  'mn.meeting': `SELECT id::text AS id, '会议《' || COALESCE(title, '') || '》' || COALESCE(' ' || to_char(meeting_date, 'YYYY-MM-DD'), '') AS label FROM v_mn_meeting WHERE id::text = ANY($1::text[])`,
};

async function resolveNodeLabels(
  pool: pg.Pool,
  refs: Array<{ type: string; id: string }>,
): Promise<Map<string, string>> {
  const byType = new Map<string, Set<string>>();
  for (const r of refs) {
    if (!r.type || !r.id) continue;
    let set = byType.get(r.type);
    if (!set) {
      set = new Set();
      byType.set(r.type, set);
    }
    set.add(r.id);
  }

  const out = new Map<string, string>();
  for (const [type, ids] of byType.entries()) {
    const sql = NODE_TEXT_QUERIES[type];
    if (!sql) continue;
    const res = await pool.query(sql, [[...ids]]);
    for (const row of res.rows as Array<{ id: string; label: string }>) {
      out.set(`${type}:${row.id}`, row.label);
    }
  }
  return out;
}

function renderSampleMarkdown(samples: L2SampleRow[], requested: number, totalL2: number, measuredAt: string): string {
  const lines: string[] = [
    '# ADR-006 P0.10 · L2 跨会议关系人工抽样标注表',
    '',
    `> 采样时间：${measuredAt} · 请求抽样数：${requested} · 当前库内 L2 总数：${totalL2} · 实际导出：${samples.length}`,
    '> 生成脚本：`cd api && npx tsx scripts/metrics/why-baseline.ts --sample 30 --export-sample ../03-architecture/ADR/006-p010-l2-sample.md`',
    '',
  ];

  if (samples.length < requested) {
    lines.push(
      `> [!NOTE]`,
      `> 当前本地库仅存在 **${totalL2} 条** L2 跨会议关系（因 \`staged\` 仅跑过少量会议，尚未达到 30 条统计样本门槛）。`,
      `> 待 P1.9 在试点 workspace 批量运行 \`staged\` 后，可重新运行本脚本导出完整 30 条抽样表。`,
      '',
    );
  }

  lines.push(
    '## 标注说明',
    '- **判定（人工填写）**：`✓` 准确 / `✗` 误连 / `?` 边界不确定',
    '- 准确率计算：`准确数 / (准确数 + 误连数)`，目标 `≥ 85%`',
    '',
    '| # | 关系 | 状态 | 置信度 | 源节点 | 目标节点 | 证据摘要 | 判定 (`✓`/`✗`/`?`) | 备注 |',
    '|---|---|---|---:|---|---|---|---|---|',
  );

  samples.forEach((s, idx) => {
    const ev =
      s.evidence && typeof s.evidence === 'object'
        ? JSON.stringify(s.evidence).slice(0, 80)
        : String(s.evidence ?? '');
    lines.push(
      `| ${idx + 1} | \`${s.rel}\` | ${s.status} | ${s.confidence != null ? Number(s.confidence).toFixed(2) : '—'} | \`${s.src_type}\` ${escMd(s.src_text.slice(0, 60))} | \`${s.dst_type}\` ${escMd(s.dst_text.slice(0, 60))} | ${escMd(ev)} | | |`,
    );
  });

  lines.push('');
  return lines.join('\n');
}

async function main() {
  const { json, sampleSize, exportSamplePath } = parseArgs(process.argv.slice(2));
  const pool = new pg.Pool({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME || 'author',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD,
  });

  const measuredAt = new Date().toISOString();

  try {
    // 1. 会后结构化结果可用时间（mn_runs: created_at -> finished_at）
    const latencyAllRes = await pool.query(`
      SELECT
        COUNT(*)::int AS count,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (finished_at - created_at))) AS median_sec,
        percentile_cont(0.9) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (finished_at - created_at))) AS p90_sec
      FROM mn_runs
      WHERE state = 'succeeded'
        AND created_at IS NOT NULL
        AND finished_at IS NOT NULL
        AND finished_at >= created_at
    `);
    const latencyByModeRes = await pool.query(`
      SELECT
        COALESCE(metadata->>'mode', 'multi-axis') AS mode,
        COUNT(*)::int AS count,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (finished_at - created_at))) AS median_sec,
        percentile_cont(0.9) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (finished_at - created_at))) AS p90_sec,
        MIN(EXTRACT(EPOCH FROM (finished_at - created_at))) AS min_sec,
        MAX(EXTRACT(EPOCH FROM (finished_at - created_at))) AS max_sec
      FROM mn_runs
      WHERE state = 'succeeded'
        AND created_at IS NOT NULL
        AND finished_at IS NOT NULL
        AND finished_at >= created_at
      GROUP BY 1
      ORDER BY count DESC
    `);

    // 2. 引文命中率（staged Stage 4 quoteHitRate）
    const quoteRes = await pool.query(`
      WITH q AS (
        SELECT
          COALESCE(
            NULLIF(metadata->'staged'->'stage4'->>'quoteHitRate', '')::numeric,
            NULLIF(metadata->'staged'->'stage4'->'qualityReport'->'quotes'->>'hitRate', '')::numeric
          ) AS hit_rate
        FROM mn_runs
        WHERE state = 'succeeded'
          AND metadata ? 'staged'
      )
      SELECT
        COUNT(hit_rate)::int AS sample_runs,
        AVG(hit_rate)::float8 AS avg_hit_rate,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY hit_rate) AS median_hit_rate,
        MIN(hit_rate)::float8 AS min_hit_rate,
        MAX(hit_rate)::float8 AS max_hit_rate
      FROM q
      WHERE hit_rate IS NOT NULL
    `);

    // 3. 承诺被跟踪到明确状态的比例
    const commitRes = await pool.query(`
      SELECT
        COUNT(*)::int AS active_total,
        COUNT(*) FILTER (WHERE state IN ('done', 'slipped'))::int AS terminal_tracked,
        COUNT(*) FILTER (WHERE state IN ('done', 'slipped', 'at_risk'))::int AS non_default_tracked,
        COUNT(*) FILTER (WHERE state = 'done')::int AS done_count,
        COUNT(*) FILTER (WHERE state = 'slipped')::int AS slipped_count,
        COUNT(*) FILTER (WHERE state = 'at_risk')::int AS at_risk_count,
        COUNT(*) FILTER (WHERE state = 'on_track')::int AS on_track_count
      FROM mn_commitments
      WHERE COALESCE(node_status, 'active') = 'active'
    `);

    // 4. 跨会议关系（L2）总数、状态分布 & 抽样
    const l2StatsRes = await pool.query(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'active')::int AS active_count,
        COUNT(*) FILTER (WHERE status = 'proposed')::int AS proposed_count,
        COUNT(*) FILTER (WHERE status = 'rejected')::int AS rejected_count,
        COUNT(*) FILTER (WHERE status = 'retracted')::int AS retracted_count
      FROM mn_relations
      WHERE trim(layer) = 'L2'
    `);

    const l1StatsRes = await pool.query(`
      SELECT COUNT(*)::int AS total FROM mn_relations WHERE trim(layer) = 'L1' AND status = 'active'
    `);

    const l2RawRes = await pool.query(
      `
      SELECT
        id::text AS id,
        rel,
        status,
        confidence::float8 AS confidence,
        created_by,
        src_type,
        src_id::text AS src_id,
        dst_type,
        dst_id::text AS dst_id,
        meeting_date::text AS meeting_date,
        evidence
      FROM mn_relations
      WHERE trim(layer) = 'L2'
        -- 只抽系统当前仍主张的关系；retracted / rejected 已被撤回，不应计入准确率
        AND status IN ('active', 'proposed')
       -- 人工写入的边（如规划台承诺清理）不是 LLM 产出，不计入准确率抽样
       AND created_by <> 'human'
      ORDER BY md5(id::text)
      LIMIT $1
      `,
      [sampleSize],
    );

    const rawSamples = l2RawRes.rows as Array<Omit<L2SampleRow, 'src_text' | 'dst_text'>>;
    const labels = await resolveNodeLabels(
      pool,
      rawSamples.flatMap((r) => [
        { type: r.src_type, id: r.src_id },
        { type: r.dst_type, id: r.dst_id },
      ]),
    );
    const l2Samples: L2SampleRow[] = rawSamples.map((r) => ({
      ...r,
      src_text: labels.get(`${r.src_type}:${r.src_id}`) ?? r.src_id,
      dst_text: labels.get(`${r.dst_type}:${r.dst_id}`) ?? r.dst_id,
    }));

    const commit = commitRes.rows[0];
    const l2 = l2StatsRes.rows[0];
    const quote = quoteRes.rows[0];
    const latencyAll = latencyAllRes.rows[0];
    const latencyByMode = latencyByModeRes.rows as ModeLatencyRow[];

    const report = {
      measuredAt,
      latency: {
        overall: {
          count: Number(latencyAll.count),
          medianSec: latencyAll.median_sec != null ? Number(latencyAll.median_sec) : null,
          p90Sec: latencyAll.p90_sec != null ? Number(latencyAll.p90_sec) : null,
        },
        byMode: latencyByMode.map((r) => ({
          mode: r.mode,
          count: Number(r.count),
          medianSec: r.median_sec != null ? Number(r.median_sec) : null,
          p90Sec: r.p90_sec != null ? Number(r.p90_sec) : null,
        })),
      },
      quoteHitRate: {
        sampleRuns: Number(quote.sample_runs),
        avg: quote.avg_hit_rate != null ? Number(quote.avg_hit_rate) : null,
        median: quote.median_hit_rate != null ? Number(quote.median_hit_rate) : null,
        min: quote.min_hit_rate != null ? Number(quote.min_hit_rate) : null,
        max: quote.max_hit_rate != null ? Number(quote.max_hit_rate) : null,
      },
      commitments: {
        activeTotal: Number(commit.active_total),
        terminalTracked: Number(commit.terminal_tracked),
        terminalRatio: commit.active_total > 0 ? Number(commit.terminal_tracked) / Number(commit.active_total) : null,
        nonDefaultTracked: Number(commit.non_default_tracked),
        nonDefaultRatio: commit.active_total > 0 ? Number(commit.non_default_tracked) / Number(commit.active_total) : null,
        breakdown: {
          done: Number(commit.done_count),
          slipped: Number(commit.slipped_count),
          at_risk: Number(commit.at_risk_count),
          on_track: Number(commit.on_track_count),
        },
      },
      relations: {
        l1ActiveTotal: Number(l1StatsRes.rows[0].total),
        l2Total: Number(l2.total),
        l2Active: Number(l2.active_count),
        l2Proposed: Number(l2.proposed_count),
        l2ProposedRatio: l2.total > 0 ? Number(l2.proposed_count) / Number(l2.total) : null,
        l2Rejected: Number(l2.rejected_count),
        l2Retracted: Number(l2.retracted_count),
        sampledCount: l2Samples.length,
      },
      l2Samples,
    };

    if (exportSamplePath) {
      const absOut = path.resolve(process.cwd(), exportSamplePath);
      fs.mkdirSync(path.dirname(absOut), { recursive: true });
      fs.writeFileSync(
        absOut,
        renderSampleMarkdown(l2Samples, sampleSize, report.relations.l2Total, measuredAt),
        'utf8',
      );
    }

    if (json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }

    console.log(`\n=== WHY 基线实测报告 (${measuredAt}) ===\n`);
    console.log(`1. 会后结构化结果可用时间（mn_runs created_at -> finished_at）`);
    console.log(
      `   全量 (${report.latency.overall.count} runs): 中位数 ${formatDuration(report.latency.overall.medianSec)} | P90 ${formatDuration(report.latency.overall.p90Sec)}`,
    );
    for (const m of report.latency.byMode) {
      console.log(
        `   - ${m.mode.padEnd(12)} (${String(m.count).padStart(4)} runs): 中位数 ${formatDuration(m.medianSec)} | P90 ${formatDuration(m.p90Sec)}`,
      );
    }

    console.log(`\n2. 引文命中率（staged Stage 4 quoteHitRate）`);
    console.log(
      `   样本 ${report.quoteHitRate.sampleRuns} 次 staged run: 中位数 ${formatPct(report.quoteHitRate.median)} | 均值 ${formatPct(report.quoteHitRate.avg)} | 区间 [${formatPct(report.quoteHitRate.min)}, ${formatPct(report.quoteHitRate.max)}]`,
    );

    console.log(`\n3. 承诺状态跟踪比例（mn_commitments active=${report.commitments.activeTotal}）`);
    console.log(
      `   终态跟踪 (done+slipped): ${report.commitments.terminalTracked}/${report.commitments.activeTotal} (${formatPct(report.commitments.terminalRatio)})`,
    );
    console.log(
      `   非默认态 (done+slipped+at_risk): ${report.commitments.nonDefaultTracked}/${report.commitments.activeTotal} (${formatPct(report.commitments.nonDefaultRatio)})`,
    );
    console.log(
      `   明细: done=${report.commitments.breakdown.done}, slipped=${report.commitments.breakdown.slipped}, at_risk=${report.commitments.breakdown.at_risk}, on_track=${report.commitments.breakdown.on_track}`,
    );

    console.log(`\n4. 跨会议关系（L2）`);
    console.log(
      `   L2 总数: ${report.relations.l2Total} (active=${report.relations.l2Active}, proposed=${report.relations.l2Proposed} [${formatPct(report.relations.l2ProposedRatio)}], rejected=${report.relations.l2Rejected}, retracted=${report.relations.l2Retracted}) | L1 active=${report.relations.l1ActiveTotal}`,
    );
    console.log(`   已抽样 ${report.relations.sampledCount} 条（目标 ${sampleSize} 条）`);
    if (exportSamplePath) {
      console.log(`   抽样表已导出: ${exportSamplePath}`);
    }
    console.log('');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[why-baseline] failed:', err);
  process.exit(1);
});
