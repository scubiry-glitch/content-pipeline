import { describe, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import {
  archiveSettingsSchema,
  ArchiveSettingsError,
  heldShas,
  saveArchiveSettings,
} from '../../../src/modules/content-library/sources/archive/settings.js';
import { archiveDocument } from '../../../src/modules/content-library/sources/archive/document.js';

const base = {
  workspaces: { '98wiki': 'default', '99wiki': '99wiki' },
  secretReasons: ['商密', '薪酬', '客户名单', '未公开'],
  autoPublish: { enabled: false, minSignalTier: 'low' },
  autoHoldMeetingFiles: false,
  holds: [{ sha256: 'a'.repeat(64), note: '会议纪要' }],
  ingestIntervalMinutes: 30,
  enrichment: { enabled: false, dailyAt: '03:00', maxPerRun: 50 },
};

function fakeDb(handlers: Array<[RegExp, (params: unknown[]) => { rows: unknown[]; rowCount?: number }]>) {
  const calls: string[] = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push(sql);
      const hit = handlers.find(([re]) => re.test(sql));
      if (!hit) throw new Error('unexpected query: ' + sql);
      return hit[1](params);
    },
  } as unknown as PoolClient;
  return { db, calls };
}

describe('archive settings (ADR-006 P6.2)', () => {
  it('accepts the migration default and rejects unknown or malformed fields', () => {
    expect(archiveSettingsSchema.parse(base).holds[0].note).toBe('会议纪要');
    expect(() => archiveSettingsSchema.parse({ ...base, extra: 1 })).toThrow();
    expect(() => archiveSettingsSchema.parse({ ...base, holds: [{ sha256: 'xyz' }] })).toThrow();
    expect(() => archiveSettingsSchema.parse({ ...base, holds: [...base.holds, ...base.holds] })).toThrow();
    expect(() => archiveSettingsSchema.parse({ ...base, ingestIntervalMinutes: 5 })).toThrow();
    expect(() => archiveSettingsSchema.parse({ ...base, enrichment: { ...base.enrichment, dailyAt: '25:00' } })).toThrow();
  });

  it('accepts a separately mapped public-affairs source without changing legacy mappings', () => {
    const settings = archiveSettingsSchema.parse({ ...base, workspaces: { ...base.workspaces, 'public-affairs': 'public-team' } });
    expect(settings.workspaces['public-affairs']).toBe('public-team');
    expect(settings.workspaces['98wiki']).toBe('default');
    expect(archiveSettingsSchema.parse(base).workspaces).not.toHaveProperty('public-affairs');
  });

  it('rejects a mapping to a workspace that does not exist', async () => {
    const { db } = fakeDb([[/FROM workspaces/, () => ({ rows: [{ slug: 'default' }] })]]);
    await expect(saveArchiveSettings(db, base, 1, 'u1')).rejects.toMatchObject({ status: 400 });
  });

  it('refuses a stale revision instead of overwriting', async () => {
    const { db, calls } = fakeDb([
      [/FROM workspaces/, () => ({ rows: [{ slug: 'default' }, { slug: '99wiki' }] })],
      [/UPDATE content_archive_settings/, () => ({ rows: [], rowCount: 0 })],
    ]);
    const err = await saveArchiveSettings(db, base, 3, 'u1').catch((e) => e);
    expect(err).toBeInstanceOf(ArchiveSettingsError);
    expect(err.status).toBe(409);
    expect(calls.some((c) => /settings_history/.test(c))).toBe(false);
  });

  it('holds come from the manual list, plus meeting duplicates only when the switch is on', async () => {
    const meeting = 'b'.repeat(64);
    const { db } = fakeDb([
      [/SELECT id FROM workspaces WHERE slug=\$1/, () => ({ rows: [{ id: 'ws' }] })],
      [/set_config/, () => ({ rows: [] })],
      [/WITH meetings/, () => ({ rows: [{ sha256: meeting }] })],
    ]);
    const off = archiveSettingsSchema.parse(base);
    expect([...(await heldShas(db, off))]).toEqual(['a'.repeat(64)]);
    expect([...(await heldShas(db, { ...off, autoHoldMeetingFiles: true }))].sort()).toEqual(['a'.repeat(64), meeting]);
  });

  it('automatic meeting holds only use the requested source and its target workspace', async () => {
    const settings = archiveSettingsSchema.parse({ ...base, autoHoldMeetingFiles: true,
      workspaces: { ...base.workspaces, 'public-affairs': 'public-team' } });
    const targets: unknown[] = [];
    const { db } = fakeDb([
      [/SELECT id FROM workspaces WHERE slug=\$1/, (p) => {
        targets.push(p[0]);
        return { rows: [{ id: p[0] }] };
      }],
      [/set_config/, () => ({ rows: [] })],
      [/WITH meetings/, (p) => ({ rows: p[1] === '98wiki' ? [{ sha256: 'b'.repeat(64) }] : [] })],
    ]);
    expect([...(await heldShas(db, settings, 'public-affairs'))]).toEqual(['a'.repeat(64)]);
    expect(targets).toEqual(['public-team']);
  });

  it('secret reasons from settings decide which confidential files become secret', () => {
    const row = {
      id: 'r', sha256: 'c'.repeat(64), text_sha256: 'd'.repeat(64), title: '方案', original_filename: '方案.pdf',
      extracted_text: '正文', source_domain: '98wiki' as const, source_channel: 'feishu', source_path: '方案.pdf',
      document_id: 'doc', document_date: null, signal_score: null, signal_tier: 'high' as const,
      confidential: true, confidentiality_reasons: ['内部'], document_enrichment: null, updated_at: '2026-12-10',
    };
    expect(archiveDocument(row).confidentiality).toBe('internal');
    expect(archiveDocument(row, ['内部']).confidentiality).toBe('secret');
  });
});

describe('migration 035', () => {
  it('is on the boot list and its seed passes the settings schema', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const boot = readFileSync(resolve(import.meta.dirname, '../../../src/db/ensureKnowledgeSchema.ts'), 'utf8');
    expect(boot).toContain("'035-archive-settings.sql'");
    const sql = readFileSync(
      resolve(import.meta.dirname, '../../../src/modules/content-library/migrations/035-archive-settings.sql'),
      'utf8',
    );
    for (const key of Object.keys(base)) expect(sql).toContain(`'${key}'`);
    expect(sql).toMatch(/ON CONFLICT \(id\) DO NOTHING/);
  });
});
