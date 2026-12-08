import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureTaxonomySchema } from '../../../src/services/taxonomyService.js';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../../../src/db/connection.js', () => ({ query }));

describe('taxonomy bootstrap during meeting analysis', () => {
  beforeEach(() => query.mockReset());

  it.each([
    { has_column: true, has_index: true },
    { has_column: true, has_index: false },
    { has_column: false, has_index: false },
  ])('only creates missing assets columns and indexes ($has_column, $has_index)', async (assets) => {
    query.mockImplementation(async (_sql: string, args?: string[]) => ({
      rows: [args?.[0] === 'assets' ? assets : { has_column: true, has_index: true }],
    }));
    await ensureTaxonomySchema();
    const statements = query.mock.calls.map(([sql]) => String(sql));
    expect(statements.some(sql => /ALTER TABLE assets\s/.test(sql))).toBe(!assets.has_column);
    expect(statements.some(sql => sql.includes('CREATE INDEX IF NOT EXISTS idx_assets_taxcode'))).toBe(!assets.has_index);
  });
});
