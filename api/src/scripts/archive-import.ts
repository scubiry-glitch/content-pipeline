// 本地运维入口。--capture-holds 只生成排除清单；--source 预演，显式 --apply 才提交一个工作区。
// 不给 --holds 时读文档归档设置（ADR-006 P6.2）：目的工作区、密级升级理由、暂缓名单 + 与会议重复的文件。
import 'dotenv/config';
import type { PoolClient } from 'pg';
import { parseArgs } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { closePool, getClient } from '../db/connection.js';
import { applyArchiveImport, runArchiveImport } from '../modules/content-library/sources/archive/import.js';
import { heldShas, meetingDuplicateShas, readArchiveSettings } from '../modules/content-library/sources/archive/settings.js';

async function readArchive<T>(read: (db: PoolClient) => Promise<T>) {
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

async function readHoldsFile(file: string) {
  const hashes: unknown = JSON.parse(await readFile(file, 'utf8'));
  if (
    !Array.isArray(hashes) ||
    !hashes.length ||
    hashes.some((h) => typeof h !== 'string' || !/^[a-f0-9]{64}$/.test(h)) ||
    new Set(hashes).size !== hashes.length
  ) {
    throw new Error('会议暂缓清单必须包含唯一且有效的文件 SHA-256');
  }
  return new Set<string>(hashes);
}

async function main() {
  const { values } = parseArgs({
    options: {
      source: { type: 'string' },
      holds: { type: 'string' },
      'expect-preview': { type: 'string' },
      'capture-holds': { type: 'boolean' },
      apply: { type: 'boolean' },
    },
  });
  const capture = values['capture-holds'];
  const source = values.source;
  if (capture ? !values.holds || !!source || values.apply : source !== '98wiki' && source !== '99wiki' && source !== 'public-affairs') {
    throw new Error(
      '用法: --capture-holds --holds <新文件> 或 --source 98wiki|99wiki|public-affairs [--holds <已确认的文件>] [--apply]',
    );
  }
  const holdsFile = values.holds;
  if (capture && holdsFile) {
    const holds = [...(await readArchive(meetingDuplicateShas))].sort();
    await writeFile(
      holdsFile,
      JSON.stringify(
        holds,
        null,
        2,
      ) + '\n',
      { flag: 'wx', mode: 0o600 },
    );
    console.log(JSON.stringify({ held: holds.length, file: holdsFile }));
    return;
  }
  const { settings } = await readArchive(readArchiveSettings);
  const domain = source as '98wiki' | '99wiki' | 'public-affairs';
  if (!settings.workspaces[domain]) throw Error('请先配置此归档来源的目的工作区');
  const options = {
    domain,
    apply: !!values.apply,
    held: holdsFile ? await readHoldsFile(holdsFile) : await readArchive((db) => heldShas(db, settings, domain)),
    workspaceSlug: settings.workspaces[domain],
    secretReasons: settings.secretReasons,
  };
  const expected = values['expect-preview'];
  if (values.apply) {
    const workspace = await readArchive(
      async (db) =>
        (await db.query('SELECT id FROM workspaces WHERE slug=$1', [options.workspaceSlug]))
          .rows[0],
    );
    if (!workspace) throw Error('正式导入前须先建立目的工作区');
    console.log(JSON.stringify(await applyArchiveImport(workspace.id, options, expected), null, 2));
    return;
  }
  const stats = await readArchive((db) => runArchiveImport(db, options));
  if (expected && stats.fingerprint !== expected) throw Error('当前批次与已确认的预演不同，整批回滚');
  console.log(JSON.stringify(stats, null, 2));
}
main()
  .finally(closePool)
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
