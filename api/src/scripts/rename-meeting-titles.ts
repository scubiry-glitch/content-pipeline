// rename-meeting-titles.ts — 会议纪要标题清洗（确定性规则，无 LLM）
//
// 背景：库内 title 是原始文件名（含时间戳前缀、「转写_」「-逐字稿文本-1」等文件系统噪音），
// 多场飞书默认会议名完全重复（「赵一濛(千丈松)的快速会议」×4），无法区分。
//
// 规则（按优先级）：
//   1. 主题来源：content 首个 `# ` heading（6-40 字、非噪音词） > 文件名清洗
//   2. 日期前缀：occurred_at > 文件名前导日期 → 统一「YYYY-MM-DD 」；occurred_at 有时间部分且
//      同日多场同名 → 追加「HH:MM 」消歧
//   3. 文件名清洗：去扩展名 / 去前导时间戳 / 去「转写_」「-逐字稿文本-1」「_智能纪要」等尾巴
//   4. 原始 title 已存 metadata.filename / 本次再存 metadata.originalTitle，可随时回滚
//
// 用法：
//   npx tsx src/scripts/rename-meeting-titles.ts            # dry-run 打印对照
//   npx tsx src/scripts/rename-meeting-titles.ts --execute  # 真跑
//   npx tsx src/scripts/rename-meeting-titles.ts --ids <前缀,前缀>  # 指定会议
import dotenv from 'dotenv';
dotenv.config();
import { query, closePool } from '../db/connection.js';

const args = process.argv.slice(2);
const EXECUTE = args.includes('--execute');
const idsIdx = args.indexOf('--ids');
const FORCE_IDS: string[] = idsIdx >= 0 ? String(args[idsIdx + 1] ?? '').split(',').filter(Boolean) : [];

const NOISE = /[-_ ]?(转写|逐字稿|速记|文本|智能纪要|会议记录|录音|转{2}写)$/;

/** 文件名 → 清洗主题 */
function cleanFilename(name: string): string {
  let t = name.replace(/\.(md|txt|markdown|docx|doc|pdf)$/i, '').trim();
  t = t.replace(/^(文字记录|会议记录|转写记录|录音|新录音)[:：\-]?\s*/, '');
  // 前导日期时间戳：20260724110456- / 20260724_ / 20260724-
  t = t.replace(/^\d{14}[-_ ]?/, '').replace(/^(\d{8})[-_ ]?/, '$1 ');
  // 噪音词：转写_、逐字稿文本-1、智能纪要 等（可重复出现）
  t = t.replace(/^转写[_ ]/, '');
  t = t.replace(/[-_ ](逐字稿|速记|录音|文本|智能纪要|会议记录)\d*$/g, '');
  t = t.replace(/[-_ ]\d{1,2}$/g, (m, _o, s) => (s > 12 ? '' : m)); // 尾巴「-1」去重序号（保守：仅在长标题时去）
  t = t.replace(/[-_ ]{2,}/g, ' ').trim();
  return t;
}

/** 从标题中提取日期（中文日期 / 8位数字日期），并从标题中去掉日期形态 */
function extractDate(s: string): { date: string | null; clean: string } {
  let clean = s;
  let date: string | null = null;
  const mc = clean.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
  if (mc) date = `${mc[1]}-${mc[2].padStart(2, '0')}-${mc[3].padStart(2, '0')}`;
  else {
    const m8 = clean.match(/(?:^|[-_ .:：])(\d{8})(?:[-_ .:：]|$)/);
    if (m8) { const d = m8[1]; date = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`; }
  }
  clean = clean
    .replace(/\s*\d{4}年\d{1,2}月\d{1,2}日\s*/g, ' ')
    .replace(/(?:^|[-_ .:：])\d{8}(?:[-_ .:：]|$)/g, ' ')
    .replace(/(?:^|[-_ .:：])\d{4}-\d{2}-\d{2}(?:[-_ .:：]|$)/g, ' ')
    .replace(/^\d{8}\s+/, '')
    .replace(/[-_ ]{2,}/g, ' ')
    .trim();
  return { date, clean };
}

/** content 首个干净 `#` 标题 */
function firstHeading(content: string): string | null {
  const m = content.match(/^#\s+(.+)$/m);
  if (!m) return null;
  let h = m[1].replace(/\s+/g, ' ').trim();
  // 妙记导出默认标题「文字记录：xxx 2026年5月29日」——去前缀，日期另行提取
  h = h.replace(/^文字记录[:：]\s*/, '');
  if (h.length < 6 || h.length > 40) return null;
  if (NOISE.test(h)) return null;
  if (/^(会议|纪要|速记|记录|出场人物|参会|说话人)/.test(h)) return null;
  if (!/[一-龥A-Za-z]/.test(h)) return null;
  return h;
}

function fmtDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function main() {
  const where = FORCE_IDS.length
    ? `id::text LIKE ANY(ARRAY[${FORCE_IDS.map((p) => `'${p}%'`)}]) AND metadata->'analysis' IS NOT NULL`
    : `metadata->'analysis' IS NOT NULL`;
  const r = await query(`
    SELECT id::text AS mid, title, content, workspace_id,
           metadata->>'filename' AS fname, metadata->>'originalTitle' AS otitle,
           metadata->>'occurred_at' AS occ
    FROM assets WHERE type='meeting_minutes' AND ${where}
    ORDER BY title`);
  const rows = r.rows as any[];

  // 同 workspace 标题计数（消歧用）
  const nextTitle = new Map<string, string>();
  const dupCounter = new Map<string, number>();
  let changed = 0;

  for (const x of rows) {
    const orig: string = String(x.title ?? '');
    if (x.otitle && x.otitle !== orig) continue; // 已重命名过
    if (!orig) continue;

    // 日期：occurred_at 优先，标题内嵌日期兜底
    let dateStr = '';
    let timeStr = '';
    if (x.occ) {
      const d = new Date(x.occ);
      if (!Number.isNaN(d.getTime())) {
        dateStr = fmtDate(d);
        if (d.getHours() || d.getMinutes()) timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      }
    }

    // 主题：content 首标题 > 文件名清洗；日期形态从主题中抽出（避免重复）
    const heading = firstHeading(String(x.content ?? ''));
    const raw = heading ?? cleanFilename(orig) ?? orig;
    const ex = extractDate(raw);
    if (!dateStr && ex.date) dateStr = ex.date;
    const base = ex.clean || raw;

    let title = `${dateStr ? dateStr + ' ' : ''}${base}`;
    const key = `${x.workspace_id}:${title}`;
    const n = dupCounter.get(key) ?? 0;
    dupCounter.set(key, n + 1);
    if (n > 0) {
      // 同名消歧：优先内嵌时间（occurred_at 有时间部分），否则序号
      title = timeStr ? `${dateStr} ${timeStr} ${base}` : `${title} (${n + 1})`;
    }
    nextTitle.set(x.mid, title);
    if (title !== orig) changed++;
  }

  console.log(`共 ${rows.length} 场分析过的会议，将重命名 ${changed} 场：\n`);
  let i = 0;
  for (const [mid, title] of nextTitle) {
    const row = rows.find((x) => x.mid === mid);
    if (row && title !== row.title) {
      console.log(`  ${String(row.title).slice(0, 56)}\n    → ${title}`);
      if (++i >= 30) { console.log('  …（仅显示前 30）'); break; }
    }
  }

  if (!EXECUTE) {
    console.log(`\n[dry-run] 加 --execute 生效`);
  } else {
    let ok = 0;
    for (const [mid, title] of nextTitle) {
      const row = rows.find((x) => x.mid === mid);
      if (!row || title === row.title) continue;
      await query(
        `UPDATE assets SET metadata = COALESCE(metadata,'{}'::jsonb) || jsonb_build_object(
           'originalTitle', COALESCE(metadata->>'originalTitle', metadata->>'filename', $2),
           'renamedAt', NOW()
         ), title = $3 WHERE id::text = $1 AND metadata->>'originalTitle' IS NULL`,
        [mid, row.title, title],
      );
      ok++;
    }
    console.log(`\n[execute] 已重命名 ${ok} 场`);
  }
  await closePool();
}
main().catch((e) => { console.error(e); process.exit(1); });
