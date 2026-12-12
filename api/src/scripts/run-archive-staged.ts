/**
 * 会议档案批量 staged 处理（增量 + 存量补跑）
 *
 * 用法:
 *   npx tsx src/scripts/run-archive-staged.ts [--limit N] [--only-new] [--include-legacy] [--execute]
 *
 * 行为:
 *   Phase A  扫描 /Users/oz/feishu-workspace/Weekly/会议档案 的 md/txt，
 *            调 import-meeting-archive.ts 逐份导入（内容重复自动 skip）
 *   Phase B  收集需要 staged 的会议：
 *             - Phase A 新导入的（assets 里没有 analysis._generated.by=staged）
 *             - --include-legacy 时：已导入但 analysis 来自 compose-analysis/无标记 的也补跑
 *   Phase C  串行入队 staged run 并轮询到终态（并发由 API 的 MN_RUN_CONCURRENCY 控制），
 *             每场之间停顿 RUN_GAP_MS（默认 4000ms）防 429
 *
 * 默认 dry-run（只打印计划）；--execute 才真正跑。支持断点续跑（已是 staged 的自动跳过）。
 */
import dotenv from 'dotenv';
dotenv.config();
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, basename } from 'path';
import { execFileSync } from 'child_process';
import type { PoolClient } from 'pg';
import { getClient, closePool } from '../db/connection.js';

const ARCHIVE_DIR = '/Users/oz/feishu-workspace/Weekly/会议档案';

const args = process.argv.slice(2);
const EXECUTE = args.includes('--execute');
const ONLY_NEW = args.includes('--only-new');
const INCLUDE_LEGACY = args.includes('--include-legacy');
const limitIdx = args.indexOf('--limit');
const LIMIT = limitIdx >= 0 ? Number(args[limitIdx + 1]) || 0 : 0;
const idsIdx = args.indexOf('--ids');
const FORCE_IDS: string[] = idsIdx >= 0 ? String(args[idsIdx + 1] ?? '').split(',').filter(Boolean) : [];
const RUN_GAP_MS = Number(process.env.RUN_GAP_MS ?? 4000);
const API = `http://localhost:${process.env.PORT ?? 3000}/api/v1`;
const KEY = process.env.ADMIN_API_KEY ?? 'dev-api-key';

function listFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    try {
      const st = statSync(p);
      if (st.isDirectory()) out.push(...listFiles(p, exts));
      else if (exts.some((e) => name.toLowerCase().endsWith(e))) out.push(p);
    } catch { /* skip unreadable */ }
  }
  return out.sort();
}

async function api(method: string, path: string, body?: any): Promise<any> {
  // 120s 超时：入队 POST 正常秒回；卡死时超时抛错，算 fail 继续下一场，不阻塞整批
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { 'X-API-Key': KEY, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(120_000),
  });
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${await r.text().catch(() => '')}`.slice(0, 200));
  return r.json();
}

async function runStatus(runId: string): Promise<string> {
  try {
    const r = await api('GET', `/meeting-notes/runs/${runId}`);
    return String(r?.state ?? r?.run?.state ?? r?.status ?? 'unknown');
  } catch { return 'unknown'; }
}

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

async function main(db: PoolClient) {
  if (EXECUTE) {
    const lock = await db.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked', ['meeting-archive:' + ARCHIVE_DIR]);
    if (!lock.rows[0].locked) {
      console.log('此会议档案目录已有提交任务在运行。');
      return;
    }
  }
  // ── Phase A：盘点档案 md/txt vs 库内已导入 ──
  const files = listFiles(ARCHIVE_DIR, ['.md', '.txt']);
  console.log(`[A] 档案 md/txt: ${files.length} 份`);
  const imported = await db.query(`
    SELECT id::text AS mid, title, COALESCE(metadata->'analysis'->'_generated'->>'by','(none)') AS gen_by
    FROM assets WHERE type='meeting_minutes'`);
  const byTitle = new Map<string, any>();
  for (const r of imported.rows) byTitle.set(String(r.title ?? ''), r);
  const has = (f: string) => {
    const b = basename(f);
    return byTitle.has(b) || byTitle.has(b.replace(/\.(md|txt)$/i, ''));
  };
  const notInDb = files.filter((f) => !has(f));
  console.log(`[A] 库内 meeting_minutes: ${imported.rows.length} 场；档案里未见（按标题匹配）: ${notInDb.length} 份`);

  // ── Phase A'：导入新文件（复用现有 import 脚本，dup-skip 内置）──
  if (EXECUTE && notInDb.length > 0) {
    console.log(`[A'] 导入 ${notInDb.length} 份新文件...`);
    // 分批防命令行超长
    for (let i = 0; i < notInDb.length; i += 40) {
      const chunk = notInDb.slice(i, i + 40);
      try {
        const out = execFileSync('npx', ['tsx', 'src/scripts/import-meeting-archive.ts', ...chunk], {
          cwd: process.cwd(), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 10 * 60 * 1000,
        });
        const m = out.match(/JSON:(.*)/);
        const rows = m ? JSON.parse(m[1]) : [];
        console.log(`[A'] 批 ${Math.floor(i / 40) + 1}: 导入+入队 ${rows.length} 场`);
      } catch (e: any) {
        console.error(`[A'] 批失败: ${String(e.message).slice(0, 160)}`);
      }
    }
  }

  // ── Phase B：需要 staged 的会议 ──
  let targets: Array<{ mid: string; title: string; gen_by: string }>;
  if (FORCE_IDS.length) {
    // 强制重跑：前缀解析，忽略 staged 守卫（与批跑逻辑一致）
    targets = [];
    for (const raw of FORCE_IDS) {
      const r = await db.query(`SELECT id::text AS mid, title, COALESCE(metadata->'analysis'->'_generated'->>'by','(none)') AS gen_by FROM assets WHERE id::text LIKE $1 || '%' ORDER BY id LIMIT 1`, [raw]);
      if (r.rows[0]) targets.push(r.rows[0]);
      else console.log(`⚠ --ids 前缀无匹配: ${raw}`);
    }
  } else {
  const need = await db.query(`
    SELECT id::text AS mid, title,
           COALESCE(metadata->'analysis'->'_generated'->>'by','(none)') AS gen_by,
           (metadata ? 'analysis' AND NOT (metadata->'analysis' ? '_generated')) AS unmarked
    FROM assets
    WHERE type='meeting_minutes'
      AND length(content) >= 2000
      AND (metadata->'analysis'->'_generated'->>'by') IS DISTINCT FROM 'staged'
    ORDER BY title`);
  // 已有分析但没有 _generated 标记：persistAnalysisToAsset 视为人工版本、不会覆盖 → 跑了也白跑，单独列出
  const unmarked = need.rows.filter((r: any) => r.unmarked);
  if (unmarked.length) {
    console.log(`[B] 已有无标记分析（视为人工版本，staged 不会覆盖，跳过）: ${unmarked.length} 场`);
    for (const r of unmarked) console.log(`   · ${r.mid.slice(0, 8)} ${r.title}`);
  }
  need.rows = need.rows.filter((r: any) => !r.unmarked);
  targets = (ONLY_NEW ? need.rows.filter((r) => r.gen_by === '(none)') : need.rows)
    .filter((r) => INCLUDE_LEGACY || r.gen_by === '(none)')
    // 新导入的优先，legacy（compose-analysis）靠后
    .sort((a, b) => (a.gen_by === '(none)' ? 0 : 1) - (b.gen_by === '(none)' ? 0 : 1) || String(a.title).localeCompare(String(b.title)));
  }
  console.log(`[B] 待 staged 会议: ${targets.length} 场${LIMIT ? `（--limit ${LIMIT}）` : ''}${INCLUDE_LEGACY ? '（含 legacy 补跑）' : '（仅新导入）'}`);

  if (!EXECUTE) {
    for (const r of targets.slice(0, 30)) console.log(`   - ${r.mid.slice(0, 8)} [${r.gen_by}] ${r.title}`);
    if (targets.length > 30) console.log(`   ... 共 ${targets.length} 场`);
    console.log('\n(dry-run) 加 --execute 真正执行；--include-legacy 连存量 compose-analysis 一起补跑');
    return;
  }

  // ── Phase C：串行执行 + 轮询 ──
  const list = LIMIT > 0 && !FORCE_IDS.length ? targets.slice(0, LIMIT) : targets;
  let ok = 0, fail = 0, skip = 0;
  const failed: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    // 断点续跑：已经是 staged 的跳过（--ids 强制重跑时不跳）
    if (!FORCE_IDS.length) {
      const cur = await db.query(`SELECT metadata->'analysis'->'_generated'->>'by' AS by FROM assets WHERE id::text=$1`, [r.mid]);
      if (cur.rows[0]?.by === 'staged') { skip++; continue; }
    }
    process.stdout.write(`[${i + 1}/${list.length}] ${r.title.slice(0, 40)} → `);
    try {
      const resp = await api('POST', '/meeting-notes/runs', {
        scope: { kind: 'meeting', id: r.mid }, axis: 'all', mode: 'staged', triggeredBy: 'archive-import',
        // ARCHIVE_WORKER_HINT=laptop-worker：全部交给笔记本 worker 跑；重复文档（规范文档已分析）直接跳过
        ...(process.env.ARCHIVE_WORKER_HINT ? { workerHint: process.env.ARCHIVE_WORKER_HINT } : {}),
        skipDuplicateMeetings: true,
      });
      if (String(resp?.reason ?? '').startsWith('duplicate-of:')) { skip++; console.log(`↷ 重复文档，跳过（${resp.reason}）`); continue; }
      const runId = resp?.runId;
      if (!runId) { console.log(`✗ 无 runId: ${JSON.stringify(resp).slice(0, 80)}`); fail++; failed.push(r.mid); continue; }
      // 轮询到终态（最长 30 分钟/场）
      const t0 = Date.now();
      let state = 'queued';
      while (Date.now() - t0 < 30 * 60 * 1000) {
        await sleep(15000);
        state = await runStatus(runId);
        if (['succeeded', 'failed', 'cancelled'].includes(state)) break;
      }
      if (state === 'succeeded') { ok++; console.log(`✓ ${Math.round((Date.now() - t0) / 1000)}s`); }
      else { fail++; failed.push(r.mid); console.log(`✗ ${state}（${Math.round((Date.now() - t0) / 1000)}s）`); }
    } catch (e: any) {
      // 重复文档守卫返回 400 + duplicate-of:<规范id>：算跳过，不算失败
      if (String(e.message).includes('duplicate-of:')) { skip++; console.log(`↷ 重复文档，跳过`); continue; }
      fail++; failed.push(r.mid);
      console.log(`✗ ${String(e.message).slice(0, 100)}`);
    }
    await sleep(RUN_GAP_MS);
  }
  console.log(`\n[完成] ✓ ${ok} / ✗ ${fail} / 跳过 ${skip}`);
  if (failed.length) console.log('失败清单: ' + failed.join(','));
}

async function run() {
  const db = await getClient();
  try {
    await main(db);
  } finally {
    db.release(true);
    await closePool();
  }
}
run().catch((err) => { console.error(err.message); process.exitCode = 1; });
