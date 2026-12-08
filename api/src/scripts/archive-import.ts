// 本地运维入口。--capture-holds 只生成排除清单；--source 预演，显式 --apply 才提交一个工作区。
import 'dotenv/config';
import type { PoolClient } from 'pg';
import { parseArgs } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { closePool, getClient } from '../db/connection.js';
import { archiveWorkspaces } from '../modules/content-library/sources/archive/document.js';
import { applyArchiveImport, runArchiveImport } from '../modules/content-library/sources/archive/import.js';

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
  if (!values.holds || (capture ? !!source || values.apply : source !== '98wiki' && source !== '99wiki')) {
    throw new Error(
      '用法: --capture-holds --holds <新文件> 或 --source 98wiki|99wiki --holds <已确认的文件> [--apply]',
    );
  }
  const holdsFile = values.holds;
  if (capture) {
    const holds = await readArchive(async (db) => {
      const ws = (await db.query("SELECT id FROM workspaces WHERE slug='default'")).rows[0];
      if (!ws) throw new Error('缺少已盘点的 default 会议工作区');
      await db.query("SELECT set_config('app.workspace_id',$1,true)", [ws.id]);
      // 只输出归档文件摘要，两个来源共用这次已确认的暂缓清单。
      return db.query<{ sha256: string }>(
        `WITH meetings AS MATERIALIZED (
        SELECT DISTINCT left(regexp_replace(content,'[[:space:]]','','g'),300) AS prefix
        FROM assets WHERE workspace_id=$1 AND is_deleted IS NOT TRUE AND type IN ('meeting_minutes','meeting_note','transcript')
      ) SELECT DISTINCT r.sha256 FROM archive_raw_records r JOIN meetings m
        ON left(regexp_replace(r.extracted_text,'[[:space:]]','','g'),300)=m.prefix
        WHERE r.extraction_status='success' AND r.source_domain IN ('98wiki','99wiki') AND length(m.prefix)=300 ORDER BY 1`,
        [ws.id],
      );
    });
    await writeFile(
      holdsFile,
      JSON.stringify(
        holds.rows.map((r) => r.sha256),
        null,
        2,
      ) + '\n',
      { flag: 'wx', mode: 0o600 },
    );
    console.log(JSON.stringify({ held: holds.rowCount, file: holdsFile }));
    return;
  }
  const hashes: unknown = JSON.parse(await readFile(holdsFile, 'utf8'));
  if (
    !Array.isArray(hashes) ||
    !hashes.length ||
    hashes.some((h) => typeof h !== 'string' || !/^[a-f0-9]{64}$/.test(h)) ||
    new Set(hashes).size !== hashes.length
  ) {
    throw new Error('会议暂缓清单必须包含唯一且有效的文件 SHA-256');
  }
  const options = {
    domain: source as '98wiki' | '99wiki',
    apply: !!values.apply,
    held: new Set<string>(hashes),
  };
  const expected = values['expect-preview'];
  if (values.apply) {
    const workspace = await readArchive(
      async (db) =>
        (await db.query('SELECT id FROM workspaces WHERE slug=$1', [archiveWorkspaces[options.domain]]))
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
