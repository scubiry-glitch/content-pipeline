import { expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import { runArchiveImport } from '../../../src/modules/content-library/sources/archive/import.js';
import type { ArchiveRecord } from '../../../src/modules/content-library/sources/archive/document.js';
const { storeDocument } = vi.hoisted(() => ({ storeDocument: vi.fn(async (_db, _ws, doc) => ({ id: doc.id })) }));
vi.mock('../../../src/modules/content-library/documents/store.js', () => ({ storeDocument }));
it('reuses extracted objects only through a verified public-affairs path and limits deduplication to the target workspace', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const db = { query: vi.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    if (sql.includes('SELECT id FROM workspaces')) return { rows: [{ id: 'public-ws' }] };
    if (sql.includes('to_regclass')) return { rows: [{ present: true }] };
    return { rows: [] };
  }) } as unknown as PoolClient;
  const result = await runArchiveImport(db, { domain: 'public-affairs', workspaceSlug: 'public-team', held: new Set(), apply: false });
  expect(result.workspace).toBe('public-team');
  const source = calls.find(c => c.sql.includes('FROM archive_raw_records r'))!;
  expect(source.sql).toContain('p.raw_record_id=r.id AND p.source_domain=$1');
  expect(source.sql).toContain('(r.source_domain=$1 OR origin.source_path IS NOT NULL)');
  expect(source.params[0]).toBe('public-affairs');
  expect(source.params[4]).toBe('public-ws');
  const dedup = calls.find(c => c.sql.includes('SELECT id,document_sha256'))!;
  expect(dedup.params).toEqual(['public-ws']);
  expect(dedup.sql).toContain('workspace_id=$1');
});

it.each([false, true])('preserves this source provenance while reusing only a document in its own workspace (existing=%s)', async existing => {
  storeDocument.mockClear();
  const raw: ArchiveRecord = { id: 'raw-1', sha256: 'a'.repeat(64), text_sha256: 'b'.repeat(64),
    title: '事务规划', original_filename: '事务规划.md', extracted_text: '本周事务规划及行动安排。',
    source_domain: '99wiki', source_channel: 'feishu', source_path: 'public-affairs/feishu/事务规划.md',
    document_id: 'doc-1', document_date: null, signal_score: '2', signal_tier: 'mid',
    confidential: false, confidentiality_reasons: [], document_enrichment: null, updated_at: '2026-12-11' };
  let fetched = false;
  const writes: unknown[][] = [];
  const db = { query: vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('SELECT id FROM workspaces')) return { rows: [{ id: 'public-ws' }] };
    if (sql.includes('to_regclass')) return { rows: [{ present: true }] };
    if (sql.includes('SELECT id,document_sha256')) {
      expect(params).toEqual(['public-ws']);
      return { rows: existing ? [{ id: 'existing-in-public', file: raw.sha256 }] : [] };
    }
    if (sql.includes('FROM archive_raw_records r') && !fetched) {
      fetched = true;
      return { rows: [{ ...raw, previous: false }] };
    }
    if (sql.includes('INSERT INTO content_archive_imports')) writes.push(params);
    return { rows: [] };
  }) } as unknown as PoolClient;
  const result = await runArchiveImport(db, { domain: 'public-affairs', workspaceSlug: 'public-team', held: new Set(), apply: true });
  expect(result).toMatchObject({ created: existing ? 0 : 1, duplicates: existing ? 1 : 0, failed: 0 });
  expect(storeDocument).toHaveBeenCalledTimes(existing ? 0 : 1);
  if (!existing) expect(storeDocument.mock.calls[0][2]).toMatchObject({ source: 'public-affairs' });
  expect(writes[0][0]).toBe('public-ws');
  expect(JSON.parse(writes[0][6] as string)).toMatchObject({ sourceDomain: 'public-affairs', path: raw.source_path });
});
