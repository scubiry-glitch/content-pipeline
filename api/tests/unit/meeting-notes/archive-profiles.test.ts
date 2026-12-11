import { describe, expect, it } from 'vitest';
import { archivePaths, resolveArchiveProfile } from '../../../src/modules/meeting-notes/ingest/archiveProfiles.js';
describe('meeting archive source profiles', () => {
  it('requires explicit source configuration for a new workspace', () => {
    expect(resolveArchiveProfile('new-team', {})).toBeNull();
    expect(resolveArchiveProfile('new-team', { archivePipeline: { domain: 'public-affairs' } })).toBe('public-affairs');
    expect(resolveArchiveProfile('new-team', { archivePipeline: { domain: '../default' } })).toBeNull();
  });
  it('keeps legacy folders and isolates public affairs watcher state', () => {
    expect(resolveArchiveProfile('default', {})).toBe('default');
    expect(archivePaths('default').domain).toBe('98wiki');
    const p = archivePaths('public-affairs');
    expect(p.directory).toContain('/Weekly/public-affairs/会议档案');
    expect(p.stateDirectory).toMatch(/meeting-archive-watch-public-affairs$/);
    expect(p.label).toBe('com.contentpipeline.meeting-archive-watch-public-affairs');
    expect(p.domain).toBe('public-affairs');
  });
});
