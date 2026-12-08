import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { workspaceTestDatabase } from '../../helpers/workspaceTestDatabase.js';
import { saveArchiveWorkerResult } from '../../../src/modules/content-library/sources/archive/workerResult.js';

it('publishes once per workspace, keeps source provenance, clearance and existing evidence on replay', async () => {
  const home = randomUUID(),
    bank = randomUUID();
  const fixture = await workspaceTestDatabase([home, bank]);
  const db = await fixture.pool.connect();
  try {
    await db.query(`ALTER TABLE workspaces ADD COLUMN slug text, ADD COLUMN is_shared bool DEFAULT false;
      CREATE DOMAIN vector AS text CHECK(VALUE IS NULL);
      CREATE TABLE assets(id varchar(50),workspace_id uuid,title text,content text,content_type text,filename text,
        source text,type text,tags jsonb,auto_tags jsonb,quality_score numeric,embedding vector,domain text,
        taxonomy_code text,theme_id text,document_sha256 text,signal_tier text,source_kind text,metadata jsonb,
        created_at timestamptz DEFAULT now(),confidentiality text DEFAULT 'public',is_hidden bool,is_deleted bool,
        PRIMARY KEY(workspace_id,id));
      CREATE UNIQUE INDEX doc_hash ON assets(workspace_id,document_sha256)
        WHERE document_sha256 IS NOT NULL AND is_deleted IS NOT TRUE;
      CREATE VIEW _shared_workspace_ids AS SELECT id FROM workspaces WHERE false`);
    await db.query("UPDATE workspaces SET slug=CASE WHEN id=$1 THEN 'default' ELSE '99wiki' END", [home]);
    await db.query(readFileSync('src/db/migrations/045-kernel-outbox.sql', 'utf8'));
    await db.query(readFileSync('src/modules/content-library/migrations/018-archive-imports.sql', 'utf8'));
    const doc = {
      workspace: 'default',
      domain: '98wiki',
      path: 'folder/doc.txt',
      confidentiality: 'internal',
      format: 'txt',
      sha: 'a'.repeat(64),
      version: 'v1',
      worker: 'sample',
      text: 'some text',
      points: [{ unit: 'paragraph', index: 1, text: 'some text' }],
      signalTier: 'low',
    };
    async function save(data: unknown) {
      await db.query('BEGIN');
      try {
        const v = await saveArchiveWorkerResult(db, data);
        await db.query('COMMIT');
        return v;
      } catch (e) {
        await db.query('ROLLBACK');
        throw e;
      }
    }
    const first = await save(doc);
    expect(await save(doc)).toEqual(first);
    await expect(save({ ...doc, text: 'some text changed' })).rejects.toThrow('evidence differs');
    const alias = await save({ ...doc, sha: 'b'.repeat(64), path: 'other.txt', confidentiality: 'public' });
    expect(alias.assetId).toBe(first.assetId);
    expect(alias.receiptId).not.toBe(first.receiptId);
    expect((await db.query('SELECT confidentiality FROM assets')).rows).toEqual([
      { confidentiality: 'internal' },
    ]);
    expect((await db.query('SELECT type FROM kernel_outbox')).rows).toEqual([{ type: 'doc.ingested' }]);
    expect(
      (
        await db.query(
          "SELECT metadata->'workerParsing'->>'text' body FROM content_archive_imports WHERE raw_id=$1",
          [first.receiptId],
        )
      ).rows[0].body,
    ).toBe(doc.text);
    expect((await save({ ...doc, workspace: '99wiki', domain: '99wiki' })).assetId).not.toBe(first.assetId);
    await expect(save({ ...doc, path: '../bad.txt' })).rejects.toThrow();
    const bella = {
      gateway: 'Bella',
      model: 'glm-5.3-flash',
      promptVersion: 'archive-cited-summary-v1',
      summary: 'result',
      citations: [1],
    };
    await expect(save({ ...doc, bella })).rejects.toThrow();
    const pub = {
      ...doc,
      sha: 'c'.repeat(64),
      confidentiality: 'public',
      text: 'separate source',
      points: [{ unit: 'paragraph', index: 1, text: 'source' }],
    };
    const published = await save(pub);
    expect(await save({ ...pub, bella })).toEqual(published);
    expect(await save({ ...pub, bella })).toEqual(published);
    await expect(save({ ...pub, bella: { ...bella, summary: 'changed' } })).rejects.toThrow();
    const saved = await db.query(
      "SELECT metadata->'workerParsing'->'bella' r FROM content_archive_imports WHERE raw_id=$1",
      [published.receiptId],
    );
    expect(saved.rows[0].r).toEqual(bella);
  } finally {
    db.release();
    await fixture.close();
  }
});
