// ADR-006 P4.4 · mn_topic_lineage → content_storylines 回填 + 逐行对账
//
//   npx tsx scripts/knowledge/lineage-backfill.ts            # 默认 dry-run：事务内回填 + 对账后 ROLLBACK
//   npx tsx scripts/knowledge/lineage-backfill.ts --verify   # 只读对账（切换后旧表不再更新，差异属预期）
//   npx tsx scripts/knowledge/lineage-backfill.ts --apply    # 锁住旧表写入 → 盘点 → 回填 → 对账，差异为零才 COMMIT
//
// 只在本地开发库执行。旧表保留，不删除。
import 'dotenv/config';
import { getClient } from '../../src/db/connection.js';
import { copyLegacyLineage, isClean, preflight, reconcile } from '../../src/modules/content-library/storylines/lineageBackfill.js';

const mode = process.argv.includes('--apply') ? 'apply' : process.argv.includes('--verify') ? 'verify' : 'dry-run';

async function main() {
  const db = await getClient();
  try {
    if (mode === 'verify') {
      await db.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const p = await preflight(db);
      const r = await reconcile(db);
      await db.query('COMMIT');
      console.log(JSON.stringify({ mode, preflight: p, reconcile: r, clean: isClean(p, r) }, null, 2));
      process.exitCode = isClean(p, r) ? 0 : 2;
      return;
    }
    await db.query('BEGIN');
    // 受控窗口：阻止旧写入点（EXCLUSIVE 允许读、拒绝写），在锁内盘点、回填并对账。
    await db.query('LOCK TABLE mn_topic_lineage IN EXCLUSIVE MODE');
    const p = await preflight(db);
    if (!isClean(p)) {
      await db.query('ROLLBACK');
      console.error(JSON.stringify({ mode, aborted: 'preflight', preflight: p }, null, 2));
      process.exitCode = 2;
      return;
    }
    const copied = await copyLegacyLineage(db);
    const r = await reconcile(db);
    const clean = isClean(p, r);
    if (mode === 'apply' && clean) await db.query('COMMIT');
    else await db.query('ROLLBACK');
    console.log(JSON.stringify({ mode, preflight: p, copied, reconcile: r, clean,
      committed: mode === 'apply' && clean }, null, 2));
    process.exitCode = clean ? 0 : 2;
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    db.release();
  }
}

main().then(() => process.exit()).catch((e) => {
  console.error(e);
  process.exit(1);
});
