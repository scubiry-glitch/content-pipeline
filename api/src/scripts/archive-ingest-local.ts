// Mac mini 本机文档抽取（ADR-006 P6.1，照搬 vm46 archive-ingest.mjs）。
// 默认预演：只统计会新增、补路径、跳过多少份。--apply 才写本机 archive_raw_records，并记一行 archive_ingest_runs。
// 用法：npx tsx src/scripts/archive-ingest-local.ts [--apply] [--limit N] [--sha <指纹>...] [--archive <原件根目录>]
import 'dotenv/config';
import { parseArgs } from 'node:util';
import { homedir } from 'node:os';
import path from 'node:path';
import { closePool, getClient } from '../db/connection.js';
import { loadCatalog, runLocalIngest } from '../modules/content-library/sources/archive/localIngest.js';

async function main() {
  const { values } = parseArgs({
    options: {
      apply: { type: 'boolean' },
      limit: { type: 'string' },
      sha: { type: 'string', multiple: true },
      archive: { type: 'string' },
      /** launchd 用：按设置里的抽取间隔，距上次本机入库不足间隔就跳过 */
      scheduled: { type: 'boolean' },
    },
  });
  const archiveRoot = values.archive ?? path.join(homedir(), 'Archives/content-pipeline');
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) throw new Error('--limit 须为非负整数');
  let candidates = await loadCatalog(archiveRoot);
  if (values.sha?.length) {
    const want = new Set(values.sha);
    candidates = candidates.filter((c) => want.has(c.sha));
  }
  const apply = Boolean(values.apply);
  const db = await getClient();
  try {
    await db.query('BEGIN');
    // 同一时刻只跑一份，与 vm46 的锁文件同义
    const locked = (await db.query("SELECT pg_try_advisory_xact_lock(hashtext('archive-ingest-local')) AS ok")).rows[0].ok;
    if (!locked) {
      console.log(JSON.stringify({ status: 'skipped', reason: 'already_running' }));
      await db.query('ROLLBACK');
      return;
    }
    if (values.scheduled) {
      // 迁移 035 之前没有设置表，按默认 30 分钟
      const hasSettings = (await db.query("SELECT to_regclass('content_archive_settings') IS NOT NULL AS ok")).rows[0].ok;
      const m: number = hasSettings
        ? ((await db.query("SELECT (settings->>'ingestIntervalMinutes')::int AS m FROM content_archive_settings WHERE id = 1")).rows[0]?.m ?? 30)
        : 30;
      // 留 1 分钟余量，免得 launchd 唤醒稍早于整间隔时白白跳过一轮
      const recent = (await db.query(
        "SELECT EXISTS (SELECT 1 FROM archive_ingest_runs WHERE mode = 'local' AND started_at > now() - make_interval(mins => $1) + interval '1 minute') AS r",
        [m],
      )).rows[0].r;
      const minutes = { m, recent };
      if (minutes.recent) {
        console.log(JSON.stringify({ status: 'skipped', reason: 'interval', intervalMinutes: minutes.m }));
        await db.query('ROLLBACK');
        return;
      }
    }
    const stats = await runLocalIngest(db, { archiveRoot, candidates, apply, limit });
    if (apply) {
      await db.query(
        `INSERT INTO archive_ingest_runs (completed_at, mode, status, scanned_count, inserted_count, deduped_count, extracted_count, skipped_count, failed_count, message)
         VALUES (now(), 'local', 'success', $1, $2, $3, $4, $5, $6, $7)`,
        [stats.scanned, stats.inserted, stats.deduped, stats.extracted, stats.skipped, stats.failed,
          JSON.stringify({ host: 'mac-mini', versionDropped: stats.versionDropped, errors: stats.errors.slice(0, 20) })],
      );
      await db.query('COMMIT');
    } else {
      await db.query('ROLLBACK');
    }
    console.log(JSON.stringify({ apply, ...stats, errors: stats.errors.slice(0, 20) }, null, 2));
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
    await closePool();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
