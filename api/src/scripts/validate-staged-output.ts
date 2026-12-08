/**
 * validate-staged-output.ts — Staged 产出验收（质量门）
 *
 * 对每场有 metadata.analysis 的会议跑断言清单，替代"人肉看页面发现问题"：
 *
 *  [FAIL] participants   analysis.participants 缺失/为空（而 speech_quality 有说话人）
 *                        → 用 backfill-viewc.ts --execute 补
 *  [FAIL] affect_domain  samples 的 max(t_sec) < 0.8 × 时长×60（曲线铺不满）
 *                        → 用 backfill-viewc.ts --execute 补
 *  [WARN] tension_quote  张力方缺带引文 moment（单方引文/双方均无 → 纪要型已知限制）
 *  [WARN] moment_format  moment 不符合「花名册名字：纯原文」格式：
 *                        - 前缀不在花名册（改名后残留旧称/别名未对齐）
 *                        - 无说话人前缀 / 前缀后空引文
 *                        - 引文括号内含编辑注释语（对应/校正/转引/编辑注）
 *  [WARN] tension_row_quote  mn_tensions 表的 moments 锚点缺 quote（导致 A/B 视图「无对应引用段落」）
 *  [WARN] affect_missing mn_affect_curve 无数据
 *  [WARN] sections       focusMap / consensus / crossView / newCognition 为空
 *  [WARN] speakers_zero  speech_quality 与 participants 双空（连说话人都没有）
 *  [WARN] top_participants 顶层 metadata.participants 缺失（A 视图用）
 *
 * 用法：
 *   npx tsx src/scripts/validate-staged-output.ts                    # 全部（表格摘要）
 *   npx tsx src/scripts/validate-staged-output.ts --ids id1,id2      # 指定会议
 *   npx tsx src/scripts/validate-staged-output.ts --out /tmp/r.json  # 另存 JSON 报告
 *   npx tsx src/scripts/validate-staged-output.ts --failures         # 只打印 FAIL 会议 id 列表
 */
import dotenv from 'dotenv';
dotenv.config();
import { query, closePool } from '../db/connection.js';

const argv = process.argv;
const EXECUTE_ = undefined;
const idsIdx = argv.indexOf('--ids');
const ONLY_IDS: string[] = idsIdx >= 0 ? String(argv[idsIdx + 1] ?? '').split(',').filter(Boolean) : [];
const outIdx = argv.indexOf('--out');
const OUT_FILE = outIdx >= 0 ? argv[outIdx + 1] : null;
const ONLY_FAILURES = argv.includes('--failures');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Finding = { level: 'FAIL' | 'WARN'; check: string; detail: string };
type Report = {
  mid: string; title: string;
  fail: Finding[]; warn: Finding[];
  stats: { participants: number; speakers: number; tensions: number; affectSamples: number };
};

async function main() {
  // ── 目标会议 ──
  let mids: string[];
  if (ONLY_IDS.length) {
    // 支持短前缀：非完整 UUID 时按前缀解析到实际 id
    mids = [];
    for (const raw of ONLY_IDS) {
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) { mids.push(raw); continue; }
      const r = await query(`SELECT id::text AS mid FROM assets WHERE id::text LIKE $1 || '%' ORDER BY id LIMIT 1`, [raw]);
      if (r.rows[0]) mids.push(r.rows[0].mid);
      else console.log(`⚠ --ids 前缀无匹配: ${raw}`);
    }
  } else {
    const r = await query(`
      SELECT a.id::text AS mid FROM assets a
      WHERE a.type='meeting_minutes' AND a.metadata ? 'analysis'
      ORDER BY (a.metadata->'occurred_at')::text ASC`);
    mids = r.rows.map((x: any) => x.mid);
    const missing = await query(`
      SELECT COUNT(*)::int AS n FROM assets a
      WHERE a.type='meeting_minutes' AND NOT (a.metadata ? 'analysis')`);
    if (missing.rows[0]?.n > 0) {
      console.log(`⚠ 另有 ${missing.rows[0].n} 场会议无 analysis（staged 未完成/失败），不在本次校验范围\n`);
    }
  }

  // ── 人物名缓存（批量解析 between UUID）──
  const nameByUuid = new Map<string, string>();
  {
    const all = await query(`SELECT id::text AS pid, canonical_name FROM mn_people`);
    for (const r of all.rows) nameByUuid.set(r.pid, r.canonical_name);
  }

  // ── mn_tensions 锚点（批量，供 2c 检查）──
  const mtByMeeting = new Map<string, Array<{ tension_key: string; moments: any[] }>>();
  if (mids.length > 0) {
    const mt = await query(
      `SELECT meeting_id::text AS mid, tension_key, moments FROM mn_tensions WHERE meeting_id::text = ANY($1)`,
      [mids],
    );
    for (const r of mt.rows) {
      if (!mtByMeeting.has(r.mid)) mtByMeeting.set(r.mid, []);
      mtByMeeting.get(r.mid)!.push({ tension_key: r.tension_key, moments: Array.isArray(r.moments) ? r.moments : [] });
    }
  }

  const reports: Report[] = [];

  for (const mid of mids) {
    const rep: Report = { mid, title: '', fail: [], warn: [], stats: { participants: 0, speakers: 0, tensions: 0, affectSamples: 0 } };

    const meta = await query(`
      SELECT COALESCE(a.title,'') AS title, a.metadata->'analysis' AS analysis, a.metadata->'participants' AS top_participants
      FROM assets a WHERE a.id::text=$1`, [mid]);
    const analysis = meta.rows[0]?.analysis ?? {};
    rep.title = String(meta.rows[0]?.title ?? '').slice(0, 42);

    // ── 1. participants ──
    const sq = await query(`
      SELECT COUNT(DISTINCT person_id)::int AS n FROM mn_speech_quality WHERE meeting_id::text=$1 AND person_id IS NOT NULL`, [mid]);
    const speakerCount = Number(sq.rows[0]?.n ?? 0);
    const parts: any[] = Array.isArray(analysis.participants) ? analysis.participants : [];
    rep.stats.participants = parts.length;
    rep.stats.speakers = speakerCount;
    if (parts.length === 0 && speakerCount > 0) {
      rep.fail.push({ level: 'FAIL', check: 'participants', detail: `analysis.participants 为空，但 speech_quality 有 ${speakerCount} 位说话人` });
    } else if (parts.length === 0 && speakerCount === 0) {
      rep.warn.push({ level: 'WARN', check: 'speakers_zero', detail: 'speech_quality 与 participants 双空' });
    } else if (speakerCount > 0 && parts.length < speakerCount) {
      rep.warn.push({ level: 'WARN', check: 'participants_short', detail: `participants ${parts.length} < 说话人 ${speakerCount}` });
    }
    const topParts = Array.isArray(meta.rows[0]?.top_participants) ? meta.rows[0].top_participants : [];
    if (parts.length > 0 && topParts.length === 0) {
      rep.warn.push({ level: 'WARN', check: 'top_participants', detail: '顶层 metadata.participants 缺失（A 视图 P() 回落）' });
    }

    // ── 2. 张力引文覆盖 ──
    const tensions: any[] = Array.isArray(analysis.tension) ? analysis.tension : [];
    rep.stats.tensions = tensions.length;
    if (tensions.length === 0) {
      rep.fail.push({ level: 'FAIL', check: 'tension_empty', detail: 'analysis.tension 为空' });
    }
    for (const t of tensions) {
      const between: string[] = Array.isArray(t.between) ? t.between : [];
      const moments: any[] = Array.isArray(t.moments) ? t.moments : [];
      const uuidParties = between.filter((b) => UUID_RE.test(b));
      if (uuidParties.length === 0) continue; // 非人物方（如"各分行"）不查引文
      const named = uuidParties.map((id) => ({ id, name: nameByUuid.get(id) ?? '' })).filter((p) => p.name);
      const covered = named.filter(({ name }) =>
        moments.some((m) => {
          const s = typeof m === 'string' ? m : (m?.quote ?? '');
          if (!s) return false;
          const prefix = String(s).split('：')[0] ?? '';
          return prefix.includes(name) || name.includes(prefix) || String(s).includes(name);
        }));
      const missing = named.length - covered.length;
      if (named.length > 0 && covered.length === 0) {
        rep.warn.push({ level: 'WARN', check: 'tension_quote', detail: `张力 ${t.id ?? ''} 双方均无带引文 moment` });
      } else if (missing > 0) {
        rep.warn.push({ level: 'WARN', check: 'tension_quote', detail: `张力 ${t.id ?? ''} 有 ${missing} 方缺引文（单方引文）` });
      }
    }

    // ── 2b. moment 格式（「花名册名字：纯原文」）──
    // 编辑注释混入原文会把 B 视图证据面板/立场卡弄得不像原文；前缀与花名册不对齐会让头像/名字解析走别名模糊匹配。
    if (parts.length > 0) {
      const rosterNames: string[] = parts.map((p: any) => String(p?.name ?? '')).filter(Boolean);
      // 括号内元话语：这些词出现在引文括号里基本都是编辑注（纯原文括号多为数字/口径补充）
      const META_NOTE = /(对应|校正|转引|编辑注|校注)/;
      for (const t of tensions) {
        const moments: any[] = Array.isArray(t.moments) ? t.moments : [];
        moments.forEach((m, idx) => {
          const tid = String(t.id ?? `#${tensions.indexOf(t) + 1}`);
          if (m && typeof m === 'object') {
            if (!m.quote) rep.warn.push({ level: 'WARN', check: 'moment_format', detail: `张力 ${tid} 第${idx + 1} 条 moment 对象缺 quote` });
            return;
          }
          const s = String(m ?? '');
          const ci = s.indexOf('：');
          if (ci <= 0) {
            rep.warn.push({ level: 'WARN', check: 'moment_format', detail: `张力 ${tid} 第${idx + 1} 条 moment 无「名字：」前缀` });
            return;
          }
          const prefix = s.slice(0, ci);
          const body = s.slice(ci + 1).trim();
          if (!body) {
            rep.warn.push({ level: 'WARN', check: 'moment_format', detail: `张力 ${tid} 前缀「${prefix}」后无引文内容` });
            return;
          }
          if (prefix !== '某方' && !rosterNames.some((n) => n === prefix || n.includes(prefix) || prefix.includes(n))) {
            rep.warn.push({ level: 'WARN', check: 'moment_format', detail: `张力 ${tid} 前缀「${prefix}」不在花名册（${rosterNames.slice(0, 3).join('/')}…）` });
          }
          for (const note of body.match(/（([^）]*)）/g) ?? []) {
            if (META_NOTE.test(note)) {
              rep.warn.push({ level: 'WARN', check: 'moment_format', detail: `张力 ${tid} 引文含编辑注释${note.slice(0, 24)}…` });
              break;
            }
          }
        });
      }
    }

    // ── 2c. mn_tensions 表锚点缺 quote（「无对应引用段落」的源头）──
    if (mtByMeeting.has(mid)) {
      for (const row of mtByMeeting.get(mid)!) {
        const moments: any[] = Array.isArray(row.moments) ? row.moments : [];
        const missing = moments.filter((m: any) => m && typeof m === 'object' && !m.quote).length;
        if (missing > 0) {
          rep.warn.push({ level: 'WARN', check: 'tension_row_quote', detail: `${row.tension_key} 有 ${missing}/${moments.length} 个锚点缺 quote` });
        }
      }
    }

    // ── 3. affect 曲线域覆盖 ──
    const aff = await query(`SELECT samples FROM mn_affect_curve WHERE meeting_id::text=$1`, [mid]);
    const samples: any[] = Array.isArray(aff.rows[0]?.samples) ? aff.rows[0].samples : [];
    rep.stats.affectSamples = samples.length;
    if (samples.length === 0) {
      rep.warn.push({ level: 'WARN', check: 'affect_missing', detail: 'mn_affect_curve 无 samples' });
    } else {
      // 域偏差分级：真实时间戳的短会（如 9 分钟快速会）铺不满 LLM 建议时长是正常的。
      // <25% 才是真异常（曲线只覆盖开头一小段，旧 stage3 把 turn 序号当秒的残留症状）。
      const nec = await query(`SELECT suggested_duration_min FROM mn_meeting_necessity WHERE meeting_id::text=$1`, [mid]);
      const durationMin = Number(nec.rows[0]?.suggested_duration_min) || 60;
      const maxT = Math.max(...samples.map((s: any) => Number(s.t_sec ?? s.t ?? 0)), 0);
      const ratio = maxT / (durationMin * 60);
      if (ratio < 0.25) {
        rep.fail.push({ level: 'FAIL', check: 'affect_domain', detail: `max t_sec=${maxT} 仅 ${Math.round(ratio * 100)}% × ${durationMin}min（曲线只覆盖开头）` });
      } else if (ratio < 0.8) {
        rep.warn.push({ level: 'WARN', check: 'affect_domain_short', detail: `max t_sec=${maxT} = ${Math.round(ratio * 100)}% × ${durationMin}min（真实短会或建议时长高估）` });
      }
    }

    // ── 4. 分析板块非空 ──
    for (const key of ['focusMap', 'consensus', 'crossView', 'newCognition'] as const) {
      const arr = analysis[key];
      if (!Array.isArray(arr) || arr.length === 0) {
        rep.warn.push({ level: 'WARN', check: `sections.${key}`, detail: `${key} 为空` });
      }
    }

    reports.push(rep);
  }

  // ── 输出 ──
  if (ONLY_FAILURES) {
    const fails = reports.filter((r) => r.fail.length > 0);
    console.log(fails.map((r) => r.mid).join('\n'));
  } else {
    console.log(`校验 ${reports.length} 场会议\n`);
    console.log('会议                      人名  张力  情绪  结果');
    let failN = 0, warnN = 0, passN = 0;
    const failReasons: string[] = [];
    for (const r of reports) {
      const hasFail = r.fail.length > 0;
      const hasWarn = r.warn.length > 0;
      if (hasFail) failN++; else if (hasWarn) warnN++; else passN++;
      const mark = hasFail ? '✗ FAIL' : hasWarn ? '⚠ WARN' : '✓ PASS';
      const cells = [
        `${r.stats.participants}/${r.stats.speakers}`.padEnd(7),
        String(r.stats.tensions).padEnd(5),
        String(r.stats.affectSamples).padEnd(5),
      ].join(' ');
      console.log(`${r.mid.slice(0, 8)}  ${cells}  ${mark}  ${r.title}`);
      for (const f of [...r.fail, ...r.warn]) {
        (f.level === 'FAIL' ? failReasons : []).push(`${r.mid.slice(0, 8)} [${f.level}] ${f.check}: ${f.detail}`);
      }
      if (hasFail || hasWarn) {
        for (const f of [...r.fail, ...r.warn]) console.log(`            ${f.level === 'FAIL' ? '✗' : '⚠'} ${f.check}: ${f.detail}`);
      }
    }
    console.log(`\n汇总: ✓ PASS ${passN} / ⚠ WARN ${warnN} / ✗ FAIL ${failN}`);
    if (failN > 0) {
      console.log(`\nFAIL 会议（可先跑 backfill-viewc.ts --execute 修复 participants/affect_domain）：`);
      for (const r of reports.filter((x) => x.fail.length > 0)) {
        console.log(`  ${r.mid}  ${r.fail.map((f) => f.check).join(', ')}`);
      }
    }
    if (OUT_FILE) {
      const fs = await import('fs');
      fs.writeFileSync(OUT_FILE, JSON.stringify({ generatedAt: new Date().toISOString(), reports }, null, 2));
      console.log(`\nJSON 报告已写入 ${OUT_FILE}`);
    }
  }
  await closePool();
}
void EXECUTE_;
main();
