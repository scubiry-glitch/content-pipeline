import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { getClient } from '../../../src/db/connection.js';
import { runArchiveImport } from '../../../src/modules/content-library/sources/archive/import.js';

it('真实 PostgreSQL 验证水位、跨页同文去重、会议暂缓、工作区归属和重放', async () => {
  const db = await getClient();
  await db.query('BEGIN');
  try {
    await db.query('CREATE TEMP TABLE workspaces (id uuid primary key, slug text unique) ON COMMIT DROP');
    const ws = randomUUID();
    const other = randomUUID();
    await db.query("INSERT INTO workspaces VALUES ($1,'default'),($2,'99wiki')", [ws, other]);
    await db.query('CREATE TEMP TABLE assets (LIKE public.assets INCLUDING ALL) ON COMMIT DROP');
    await db.query('CREATE TEMP TABLE kernel_outbox (LIKE public.kernel_outbox INCLUDING ALL) ON COMMIT DROP');
    await db.query('CREATE TEMP TABLE archive_raw_records ON COMMIT DROP AS TABLE public.archive_raw_records WITH NO DATA');
    await db.query('SET LOCAL search_path TO pg_temp, public');
    const migration = readFileSync('src/modules/content-library/migrations/018-archive-imports.sql','utf8');
    await db.query(migration);
    await db.query(migration);
    const held = '3'.repeat(64);
    const add = async (domain: string, sha: string, textSha: string, reasons: string[]) => {
      await db.query(`INSERT INTO archive_raw_records(id,source_domain,sha256,text_sha256,extraction_status,
        updated_at,title,original_filename,extracted_text,signal_tier,confidential,confidentiality_reasons)
        VALUES ($1,$2,$3,$4,'success','2026-12-01T01:02:03.123456Z','预算','预算.md','正文','mid',$5,$6)`,
        [randomUUID(),domain,sha,textSha,reasons.length > 0,reasons]);
    };
    await add('98wiki','1'.repeat(64),'a'.repeat(64),[]);
    await add('98wiki','2'.repeat(64),'a'.repeat(64),['商密']);
    await add('98wiki',held,'b'.repeat(64),[]);
    await add('99wiki','4'.repeat(64),'a'.repeat(64),[]);
    const options = { domain: '98wiki' as const, held: new Set([held]), pageSize: 1 };
    const preview = await runArchiveImport(db, { ...options, apply: false });
    expect(preview).toMatchObject({ created: 1, duplicates: 1, held: 1, failed: 0 });
    expect((await db.query('SELECT count(*)::int n FROM assets')).rows[0].n).toBe(0);
    // P6.3：样本都是 mid；门槛设为 high 时暂缓优先计数，其余记为 belowTier，逐份清单给出去向
    const strict = await runArchiveImport(db, { ...options, apply: false, minSignalTier: 'high', listItems: true });
    expect(strict).toMatchObject({ created: 0, duplicates: 0, held: 1, belowTier: 2 });
    expect(strict.items?.map((i) => i.action).sort()).toEqual(['belowTier', 'belowTier', 'held']);
    const first = await runArchiveImport(db, { ...options, apply: true });
    expect(first).toEqual(preview);
    const [asset] = (await db.query('SELECT * FROM assets')).rows;
    expect(asset).toMatchObject({ workspace_id: ws, confidentiality: 'secret', embedding: null });
    expect(asset.metadata.archive.rawRecordId).toBeTruthy();
    expect(asset.metadata.documentL1.points).toHaveLength(1);
    const replay = await runArchiveImport(db, { ...options, apply: true });
    expect(replay).toMatchObject({ created: 0, duplicates: 0, refreshed: 0, held: 1, failed: 0 });
    expect((await db.query('SELECT count(*)::int n FROM content_archive_imports')).rows[0].n).toBe(2);
    await db.query("UPDATE assets SET metadata=jsonb_set(metadata,'{archive,category}',to_jsonb('artifact'::text)) WHERE workspace_id=$1 AND id=$2",[ws,asset.id]);
    await db.query("UPDATE archive_raw_records SET updated_at=updated_at+interval '1 microsecond', document_enrichment='{\"v\":2}' WHERE sha256=$1",[asset.document_sha256]);
    expect(await runArchiveImport(db, { ...options, apply: true })).toMatchObject({ created: 0, refreshed: 1 });
    expect((await db.query('SELECT metadata FROM assets')).rows[0].metadata.archive).toMatchObject({ enrichment: { v: 2 }, category: 'artifact' });
    expect((await db.query("SELECT count(*)::int n FROM kernel_outbox WHERE type='doc.ingested'")).rows[0].n).toBe(1);
    expect(await runArchiveImport(db, { ...options, domain: '99wiki', apply: true })).toMatchObject({ created: 1, duplicates: 0 });
    expect((await db.query('SELECT count(DISTINCT workspace_id)::int n FROM assets')).rows[0].n).toBe(2);
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
});
