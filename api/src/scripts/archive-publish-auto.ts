// ADR-006 P6.3：按文档归档设置自动把 archive_raw_records 导入知识库。
// 用法：
//   npx tsx src/scripts/archive-publish-auto.ts [--out <清单.json>]   预演已配置来源，列出每份文件的去向（不写库）
//   npx tsx src/scripts/archive-publish-auto.ts --apply [--scheduled]  正式导入；--scheduled 时设置里自动发布关闭就跳过
// 每个来源先预演再按预演指纹提交，期间有新记录进来指纹对不上就整批回滚，下一轮再来。
import 'dotenv/config';
import type { PoolClient } from 'pg';
import { parseArgs } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { closePool, getClient } from '../db/connection.js';
import { applyArchiveImport, runArchiveImport } from '../modules/content-library/sources/archive/import.js';
import { configuredArchiveTargets, heldShas, readArchiveSettings } from '../modules/content-library/sources/archive/settings.js';

async function readOnly<T>(read: (db: PoolClient) => Promise<T>) {
  const db = await getClient();
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const value = await read(db);
    await db.query('COMMIT');
    return value;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

async function main() {
  const { values } = parseArgs({
    options: { apply: { type: 'boolean' }, scheduled: { type: 'boolean' }, out: { type: 'string' } },
  });
  const { settings, revision } = await readOnly(readArchiveSettings);
  if (values.apply && !settings.autoPublish.enabled) {
    if (values.scheduled) {
      console.log(JSON.stringify({ status: 'skipped', reason: 'autoPublish disabled', settingsRevision: revision }));
      return;
    }
    throw new Error('设置里自动发布是关闭的；先在系统设置「文档归档」里打开，或者只做预演');
  }
  const allHeld = new Set<string>();
  const report = [];
  for (const [domain, workspaceSlug] of configuredArchiveTargets(settings)) {
    const held = await readOnly((db) => heldShas(db, settings, domain));
    for (const sha of held) allHeld.add(sha);
    const options = {
      domain,
      held,
      workspaceSlug,
      secretReasons: settings.secretReasons,
      minSignalTier: settings.autoPublish.minSignalTier,
    };
    const preview = await readOnly((db) => runArchiveImport(db, { ...options, apply: false, listItems: !values.apply }));
    if (!values.apply || preview.created + preview.refreshed + preview.duplicates === 0) {
      report.push({ ...preview, applied: false });
      continue;
    }
    const workspace = await readOnly(
      async (db) => (await db.query('SELECT id FROM workspaces WHERE slug=$1', [options.workspaceSlug])).rows[0],
    );
    if (!workspace) throw new Error(`目的工作区不存在：${options.workspaceSlug}`);
    report.push({ ...(await applyArchiveImport(workspace.id, options, preview.fingerprint, true)), applied: true });
  }
  const summary = {
    apply: !!values.apply,
    settingsRevision: revision,
    minSignalTier: settings.autoPublish.minSignalTier,
    held: allHeld.size,
    domains: report.map(({ items: _items, ...rest }) => rest),
  };
  if (values.out) await writeFile(values.out, JSON.stringify({ ...summary, domains: report }, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(summary, null, 2));
}

main()
  .finally(closePool)
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
