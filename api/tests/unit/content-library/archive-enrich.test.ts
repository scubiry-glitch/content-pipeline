import { describe, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import {
  enrichOne,
  enrichPrompt,
  extractEnrichment,
  runEnrichment,
  type EnrichCall,
} from '../../../src/modules/content-library/sources/archive/enrich.js';

const good = JSON.stringify({ fiveW2H: { what: 'a' }, factCheck: { claims: [] }, expertView: {}, consensusMap: {} });

describe('archive enrichment (ADR-006 P6.4，照搬 vm46)', () => {
  it('prompt is vm46 verbatim and truncates body at 12000 chars', () => {
    const p = enrichPrompt('标题', 'x'.repeat(13000));
    expect(p).toContain('"fiveW2H":{"what":"","why":"","who":"","when":"","where":"","how":"","howMuch":""}');
    expect(p).toContain('待核验内容必须标待核验。\n标题：标题\n正文：');
    expect(p.endsWith('x'.repeat(12000))).toBe(true);
    expect(p).not.toContain('x'.repeat(12001));
  });

  it('extracts JSON wrapped in prose and rejects missing top-level keys', () => {
    expect(extractEnrichment('好的：\n```json\n' + good + '\n```').fiveW2H).toEqual({ what: 'a' });
    expect(() => extractEnrichment('没有 JSON')).toThrow('no_json');
    expect(() => extractEnrichment('{"fiveW2H":{}}')).toThrow(/missing_keys/);
  });

  it('asks the same channel to repair once, then falls back to the next channel', async () => {
    const seen: string[][] = [];
    const bad: EnrichCall = async (_s, m) => {
      seen.push(m.map((x) => x.role));
      return '{broken';
    };
    const ok: EnrichCall = async () => good;
    const r = await enrichOne([{ name: 'a', call: bad }, { name: 'b', call: ok }], 't', 'b');
    expect(r.channel).toBe('b');
    expect(seen).toEqual([['user'], ['user', 'assistant', 'user']]);
  });

  it('writes enrichment and bumps updated_at only on apply; failures do not stop the batch', async () => {
    const updates: unknown[][] = [];
    const db = {
      query: async (sql: string, params: unknown[]) => {
        if (/^\s*SELECT/.test(sql))
          return { rows: [{ document_id: 'D1', title: 't1', body_full: 'b' }, { document_id: 'D2', title: 'fail', body_full: 'b' }] };
        updates.push(params);
        expect(sql).toMatch(/document_enriched_at = now\(\), updated_at = now\(\)/);
        return { rows: [] };
      },
    } as unknown as PoolClient;
    const call: EnrichCall = async (_s, m) => (m[0].content.includes('标题：fail') ? 'nope' : good);
    const stats = await runEnrichment(db, [{ name: 'x', call }], { limit: 5, apply: true, concurrency: 2 });
    expect(stats).toMatchObject({ selected: 2, ok: 1, failed: 1, channels: { x: 1 } });
    expect(updates).toHaveLength(1);
    expect(updates[0][1]).toBe('D1');
    const preview = await runEnrichment(db, [{ name: 'x', call }], { limit: 5, apply: false });
    expect(updates).toHaveLength(1);
    expect(preview.previews).toHaveLength(1);
  });
});
