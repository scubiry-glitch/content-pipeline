/**
 * backfill-viewc.ts — C 视图（Threads）数据回填
 *
 * 修两个 staged 模式遗留问题：
 *  1. metadata.analysis.participants 为空 → C 视图信念线用 mock 人物、人数徽章 0 人
 *     来源：mn_speech_quality 的说话人 + analysis 内已解析 UUID 的人物
 *     写入：metadata.participants（顶层，A 视图用） + metadata.analysis.participants（fast-path 用）
 *  2. mn_affect_curve.samples 的 t_sec 是 turn 序号（1..10）而非真实秒数
 *     → 情绪温度曲线被压在最左 16%。按 turn 均匀铺到 [0, suggested_duration_min*60]
 *
 * 幂等：已有 participants 跳过；t_sec 已超出 turn 范围的跳过。
 *
 * 用法：
 *   npx tsx src/scripts/backfill-viewc.ts                       # 全部 staged 会议（dry-run）
 *   npx tsx src/scripts/backfill-viewc.ts --ids id1,id2 --execute
 */
import dotenv from 'dotenv';
dotenv.config();
import { query, closePool } from '../db/connection.js';

const EXECUTE = process.argv.includes('--execute');
const idsIdx = process.argv.indexOf('--ids');
const ONLY_IDS: string[] = idsIdx >= 0 ? String(process.argv[idsIdx + 1] ?? '').split(',').filter(Boolean) : [];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function initialsOf(name: string): string {
  if (!name) return '?';
  if (/^[A-Za-z]/.test(name)) {
    return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  }
  return name.slice(0, 1);
}
const TONES = ['neutral', 'warm', 'cool'] as const;

async function findStagedMeetings(): Promise<string[]> {
  const r = await query(`
    SELECT a.id::text AS mid
    FROM assets a
    WHERE a.type = 'meeting_minutes' AND a.metadata ? 'analysis'
    ORDER BY (a.metadata->'occurred_at')::text ASC`);
  return r.rows.map((x: any) => x.mid);
}

async function backfillParticipants(mid: string): Promise<boolean> {
  const cur = await query(`SELECT metadata->'analysis'->'participants' AS p FROM assets WHERE id::text=$1`, [mid]);
  const existing = cur.rows[0]?.p;
  if (Array.isArray(existing) && existing.length > 0) return false;

  // 来源1：speech_quality 说话人（发言密度视角的核心人物）
  const sq = await query(`
    SELECT sq.person_id::text AS pid, p.canonical_name, sq.quality_score::float AS score
    FROM mn_speech_quality sq LEFT JOIN mn_people p ON p.id = sq.person_id
    WHERE sq.meeting_id::text = $1 ORDER BY sq.quality_score DESC NULLS LAST`, [mid]);
  const seen = new Set<string>();
  const list: Array<{ id: string; name: string; role: string; initials: string; tone: string; speakingPct: number }> = [];
  for (const r of sq.rows) {
    if (!r.pid || seen.has(r.pid)) continue;
    seen.add(r.pid);
    list.push({
      id: r.pid, name: r.canonical_name ?? '参会人', role: '',
      initials: initialsOf(r.canonical_name ?? ''), tone: TONES[list.length % 3], speakingPct: 0,
    });
  }
  // 来源2：analysis 里引用的、已解析到 mn_people 的 UUID（tension between / crossView claimBy 等）
  const meta = await query(`SELECT metadata->'analysis' AS a FROM assets WHERE id::text=$1`, [mid]);
  const ids = new Set<string>();
  const walk = (v: any) => {
    if (typeof v === 'string' && UUID_RE.test(v)) ids.add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(meta.rows[0]?.a);
  const uuids = [...ids].filter((id) => !seen.has(id));
  if (uuids.length) {
    const pl = await query(`SELECT id::text AS pid, canonical_name FROM mn_people WHERE id::text = ANY($1)`, [uuids]);
    for (const r of pl.rows) {
      seen.add(r.pid);
      list.push({
        id: r.pid, name: r.canonical_name ?? '参会人', role: '',
        initials: initialsOf(r.canonical_name ?? ''), tone: TONES[list.length % 3], speakingPct: 0,
      });
    }
  }
  if (list.length === 0) return false;

  if (EXECUTE) {
    await query(
      `UPDATE assets SET metadata = jsonb_set(jsonb_set(metadata, '{participants}', $1::jsonb, true), '{analysis,participants}', $1::jsonb, true)
        WHERE id::text=$2`,
      [JSON.stringify(list), mid],
    );
  }
  console.log(`  ✓ participants ×${list.length}: ${list.map((p) => p.name).join(', ')}`);
  return true;
}

async function backfillAffectCurve(mid: string): Promise<boolean> {
  const r = await query(`SELECT samples, tension_peaks, insight_points FROM mn_affect_curve WHERE meeting_id::text=$1`, [mid]);
  const row = r.rows[0];
  if (!row || !Array.isArray(row.samples) || row.samples.length === 0) return false;

  const samples: any[] = row.samples;
  const nec = await query(`SELECT suggested_duration_min FROM mn_meeting_necessity WHERE meeting_id::text=$1`, [mid]);
  const durationMin = Number(nec.rows[0]?.suggested_duration_min) || 60;
  const total = durationMin * 60;

  // 幂等：与 validator 同口径 —— 已覆盖 ≥80% 时间域则跳过
  const maxOld = Math.max(...samples.map((s: any) => Number(s.t_sec ?? s.t ?? 0)), 0);
  if (maxOld >= total * 0.8) return false;

  const clamp = (v: number) => Math.max(0, Math.round(v));
  const hasTurn = samples.every((s: any) => Number.isFinite(Number(s.turn)) && Number(s.turn) > 0);
  let newSamples: any[], newPeaks: any, newPoints: any;

  if (hasTurn) {
    // turn 字段在：按 turn 均分时长，样本落在段中点
    const maxTurn = Math.max(...samples.map((s: any) => Number(s.turn)));
    const unit = total / maxTurn;
    const byTurn = (arr: any) => Array.isArray(arr)
      ? arr.map((s: any) => (Number.isFinite(Number(s?.turn)) ? { ...s, t_sec: clamp((Number(s.turn) - 0.5) * unit) } : s))
      : arr;
    newSamples = samples.map((s) => ({ ...s, t_sec: clamp((Number(s.turn) - 0.5) * unit) }));
    newPeaks = byTurn(row.tension_peaks);
    newPoints = byTurn(row.insight_points);
  } else {
    // 无 turn（旧格式/分钟刻度）：按旧值相对位置等比铺到 [0, total]
    const scaleOne = (s: any) => ({ ...s, t_sec: clamp((Number(s.t_sec ?? s.t ?? 0) / (maxOld || 1)) * total) });
    const scaleAll = (arr: any) => (Array.isArray(arr) && maxOld > 0 ? arr.map(scaleOne) : arr);
    newSamples = samples.map(scaleOne);
    newPeaks = scaleAll(row.tension_peaks);
    newPoints = scaleAll(row.insight_points);
  }

  if (EXECUTE) {
    await query(
      `UPDATE mn_affect_curve SET samples=$1::jsonb, tension_peaks=$2::jsonb, insight_points=$3::jsonb
        WHERE meeting_id::text=$4`,
      [JSON.stringify(newSamples), JSON.stringify(newPeaks), JSON.stringify(newPoints), mid],
    );
  }
  const ts = newSamples.map((s: any) => s.t_sec);
  console.log(`  ✓ affect_curve t_sec ${Math.min(...ts)}~${Math.max(...ts)}（${durationMin}min${hasTurn ? ` 均分 ${samples.length} 段` : ' 等比铺开'}）`);
  return true;
}

async function main() {
  let mids = ONLY_IDS.length ? ONLY_IDS : await findStagedMeetings();
  console.log(`目标 ${mids.length} 场会议（${EXECUTE ? 'EXECUTE' : 'dry-run'}）`);
  let pCount = 0, aCount = 0;
  for (const mid of mids) {
    console.log(`\n${mid.slice(0, 8)}`);
    if (await backfillParticipants(mid)) pCount++;
    if (await backfillAffectCurve(mid)) aCount++;
  }
  console.log(`\n汇总: participants ${pCount} 场, affect_curve ${aCount} 场${EXECUTE ? '' : '  (dry-run 未写库，加 --execute)'}`);
  await closePool();
}
main();
