// api/src/scripts/meetings/soft-delete-empty-meetings.ts
// goal: meeting-merge-view · 第一级数据清理（2026-12-10 用户批准）
// ① 软删纯空壳会议资产：正文为空（content 空）、且无任何轴数据（mn_meeting_has_axis_data=false）
//    → is_hidden=true / hidden_reason='empty_body_shell'（可回退）
// ② 补登记 same_as（source='manual'，auto 重检不会覆盖）：
//    正文 md5 全同的 6 对副本 → 正身（8025d1b1→0b50e581 由 run 层判重接住，其余 5 对为
//    12-09/12-10「原始转写稿 vs 整理版」对，auto 检测未登记）。
// 用法：
//   npx tsx src/scripts/meetings/soft-delete-empty-meetings.ts            # dry-run（默认）
//   npx tsx src/scripts/meetings/soft-delete-empty-meetings.ts --apply    # 实际执行
// 回退：备份 JSON 里记录了改动前状态；空壳 UPDATE is_hidden=false 即可，
//       same_as 行按 detected_at >= 备份时间删 manual 行。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import * as os from 'node:os';

const APPLY = process.argv.includes('--apply');
const WORKSPACE_ID = '61307c1b-f493-45d2-803d-1250ad26c14c';

// 12-09/12-10 新浪潮「原始转写稿 → 整理版」对 + run 层判重的贵阳副本。
// 均为正文 md5 全同（containment/jaccard = 1）。方向规则：标题主题化的整理版为正身。
// 727bfd33/13dfe038 对副本有 20 条问题，不在第一级（留第三级数据归并），故不在此表。
const SAME_AS_REGISTRATIONS: Array<{ dup: string; canonical: string; note: string }> = [
  { dup: '8025d1b1-8b36-4637-ab12-ebd75143b762', canonical: '0b50e581-a67d-419d-aac9-f89004dfd264', note: '贵阳旅居走查会 · run 层 duplicate-cancel' },
  { dup: '31575140-80d2-4bca-86e7-73f5a0a61287', canonical: 'c25c8509-bc16-4efb-9486-f79173495b41', note: '11-19 旅居房源评分 原始转写稿→整理版' },
  { dup: '8252112c-0537-4822-872e-696be400240f', canonical: 'f534c260-3401-49b1-a521-24535b77c528', note: '11-19 上线排期评审 逐字稿→主题化标题版' },
  { dup: '46255fd9-7d41-4c81-a9d6-66024d31ac62', canonical: '82de2e8c-1557-49ec-890a-4e2b20aa60bd', note: '11-19 专题页接口 原始转写稿→整理版' },
  { dup: '600afee2-d62b-4faf-a06a-57d2bfa97c22', canonical: '047e9495-9a67-429f-bdad-1b7f04f0ec88', note: '11-17 本地生活运营 原始转写稿→整理版' },
  { dup: 'de4d5c75-25dd-473a-abb9-e61e863662cd', canonical: '47e4d5bd-c938-4aa1-af9f-6008ca5386c2', note: '11-17 九大时刻对齐 逐字稿→主题化标题版' },
];

async function main() {
  // .env（DB_*）：worktree 下无 .env，可用 API_ENV_PATH 指向主检出的 .env
  const envPath = resolve(process.env.API_ENV_PATH ?? resolve(process.cwd(), '.env'));
  const env: Record<string, string> = {};
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*(DB_\w+)\s*=\s*(.*)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ host: env.DB_HOST, port: Number(env.DB_PORT), database: env.DB_NAME, user: env.DB_USER, password: env.DB_PASSWORD });

  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);

  // ① 空壳：正文空 + 无轴数据 + 会议类型 + 未隐藏（全库：空壳零损失，含 35c6d155/877c9caf 的 3 个）
  const shells = await pool.query(`
    SELECT a.id::text id, a.title, a.workspace_id::text ws, a.created_at
      FROM assets a
     WHERE (a.type IN ('meeting_note','meeting_minutes') OR a.metadata ? 'meeting_kind')
       AND COALESCE(a.is_hidden, FALSE) IS NOT TRUE
       AND COALESCE(length(a.content), 0) = 0
       AND mn_meeting_has_axis_data(a.id::text) IS NOT TRUE
     ORDER BY a.created_at`);

  // ② same_as 现状（避免重复登记；全库查，登记目标均在主工作区）
  const existing = await pool.query(
    `SELECT meeting_id::text m, canonical_meeting_id::text c, source FROM mn_meeting_same_as`,
  );
  const known = new Set(existing.rows.map((r: any) => r.m));
  const pending = SAME_AS_REGISTRATIONS.filter((r) => !known.has(r.dup));

  console.log(`== 会议壳清理 + same_as 补登记 (${APPLY ? 'APPLY' : 'DRY-RUN'}) ==`);
  console.log(`空壳会议（正文空、无轴数据、未隐藏）: ${shells.rows.length} 个`);
  shells.rows.forEach((r: any) => console.log(`   ${r.id.slice(0, 8)} 「${String(r.title).slice(0, 40)}」 ws=${r.ws.slice(0, 8)}`));
  console.log(`same_as 待登记: ${pending.length}/${SAME_AS_REGISTRATIONS.length} 行（manual，不被 auto 重检覆盖）`);
  pending.forEach((r) => console.log(`   ${r.dup.slice(0, 8)} → ${r.canonical.slice(0, 8)}  ${r.note}`));
  SAME_AS_REGISTRATIONS.filter((r) => known.has(r.dup)).forEach((r) => console.log(`   已登记，跳过: ${r.dup.slice(0, 8)}`));

  if (!APPLY) {
    console.log('\ndry-run 结束，未改动任何数据。加 --apply 执行。');
    await pool.end();
    return;
  }

  // 备份（改动前状态）
  const backup = {
    backupAt: now.toISOString(),
    workspaceId: WORKSPACE_ID,
    hiddenAssets: shells.rows.map((r: any) => ({ id: r.id, title: r.title, is_hidden_before: false })),
    sameAsInserts: pending.map((r) => ({ meeting_id: r.dup, canonical_meeting_id: r.canonical, source: 'manual', reason: 'duplicate' })),
  };
  const outDir = resolve(`${process.env.HOME ?? os.homedir()}`, 'content-pipeline-data');
  mkdirSync(outDir, { recursive: true });
  const backupPath = `${outDir}/meeting-merge-shell-cleanup-${stamp}.json`;
  writeFileSync(backupPath, JSON.stringify(backup, null, 2));
  console.log(`\n备份 → ${backupPath}`);

  // 执行 ①：软删空壳
  for (const row of shells.rows) {
    await pool.query(
      `UPDATE assets SET is_hidden = TRUE, hidden_at = NOW(), hidden_reason = 'empty_body_shell' WHERE id::text = $1`,
      [row.id],
    );
  }
  console.log(`软删空壳: ${shells.rows.length} 个`);

  // 执行 ②：same_as 登记（ON CONFLICT 幂等；containment/jaccard = 1 正文全同）
  let inserted = 0;
  for (const r of pending) {
    const res = await pool.query(
      `INSERT INTO mn_meeting_same_as (workspace_id, meeting_id, canonical_meeting_id, reason, containment, jaccard, source)
       VALUES ($1::uuid, $2, $3, 'duplicate', 1.000, 1.000, 'manual')
       ON CONFLICT (workspace_id, meeting_id) DO NOTHING`,
      [WORKSPACE_ID, r.dup, r.canonical],
    );
    inserted += res.rowCount ?? 0;
  }
  console.log(`same_as 登记: ${inserted} 行`);
  console.log('完成。视图过滤即刻生效（v_mn_meeting 为视图，无需刷新）。');
  await pool.end();
}

main().catch((e) => { console.error(e); process.exit(1); });
