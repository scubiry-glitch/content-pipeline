import { describe, expect, it } from 'vitest';
import { archiveAlerts, parseLaunchctl, parseSyncLog, readJobs } from '../../../src/modules/content-library/sources/archive/status.js';
import { archiveSettingsSchema } from '../../../src/modules/content-library/sources/archive/settings.js';

const settings = archiveSettingsSchema.parse({
  workspaces: { '98wiki': 'default', '99wiki': '99wiki' },
  secretReasons: [],
  autoPublish: { enabled: true, minSignalTier: 'low' },
  autoHoldMeetingFiles: true,
  holds: [],
  ingestIntervalMinutes: 30,
  enrichment: { enabled: true, dailyAt: '03:00', maxPerRun: 50 },
});
const now = new Date('2026-12-10T08:00:00Z');
const minsAgo = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();
const healthy = () => ({
  sync: { logUpdatedAt: minsAgo(5), sources: [] },
  jobs: [{ label: 'x', stage: 'sync', name: '原件同步', loaded: true, running: false, lastExitStatus: 0 }],
  db: {
    records: [{ domain: '98wiki', total: 1, extracted: 1, extractFailed: 0, new24h: 0, new7d: 0, enriched: 1, enrichBacklog: 0, latestSeen: null, latestEnriched: null }],
    runs: [
      { mode: 'local' as const, status: 'success', startedAt: minsAgo(10), completedAt: null, scanned: 1, inserted: 0, extracted: 0, failed: 0, errors: [] },
      { mode: 'enrich' as const, status: 'success', startedAt: minsAgo(600), completedAt: null, scanned: 1, inserted: 0, extracted: 1, failed: 0, errors: [] },
    ],
    failures24h: [],
    publish: [{ domain: '98wiki', workspace: 'default', workspaceExists: true, lastRun: { status: 'succeeded', startedAt: minsAgo(20), finishedAt: null, counts: {} }, unpublished: 0, pendingRefresh: 0 }],
  },
  settings,
});

describe('archive status (ADR-006 P6.5)', () => {
  it('parses launchctl list output', () => {
    expect(parseLaunchctl('{\n\t"LimitLoadToSessionType" = "Aqua";\n\t"Label" = "x";\n\t"LastExitStatus" = 256;\n};')).toEqual({ pid: null, lastExitStatus: 256 });
    expect(parseLaunchctl('\t"PID" = 812;\n\t"LastExitStatus" = 0;')).toEqual({ pid: 812, lastExitStatus: 0 });
  });

  it('marks a job unloaded when launchctl fails', async () => {
    const jobs = await readJobs(async (label) => {
      if (label.endsWith('sync')) throw new Error('Could not find service');
      return '"LastExitStatus" = 0;';
    });
    expect(jobs.map((j) => j.loaded)).toEqual([false, true, true]);
  });

  it('takes the latest sync line per source and skips noise', () => {
    const log = [
      '{"domain": "98wiki", "source_files": 500, "published": 1, "downloaded_objects": 1}',
      'Traceback (most recent call last):',
      '{"domain": "98wiki", "channel": "projects", "source_files": 878, "published": 0, "downloaded_objects": 0}',
      '{"domain": "98wiki", "source_files": 560, "published": 0, "downloaded_objects": 0}',
    ].join('\n');
    expect(parseSyncLog(log)).toEqual([
      { domain: '98wiki', channel: 'feishu', sourceFiles: 560, published: 0, downloaded: 0 },
      { domain: '98wiki', channel: 'projects', sourceFiles: 878, published: 0, downloaded: 0 },
    ]);
  });

  it('a healthy chain has no alerts', () => {
    expect(archiveAlerts(healthy(), now)).toEqual([]);
  });

  it('flags stale stages, failed jobs, and switches turned off', () => {
    const s = healthy();
    s.sync.logUpdatedAt = minsAgo(60);
    s.jobs[0].lastExitStatus = 1;
    s.db.runs[0].startedAt = minsAgo(120);
    s.db.runs[1].startedAt = minsAgo(27 * 60);
    s.db.publish[0].lastRun!.startedAt = minsAgo(90);
    s.db.records[0].enrichBacklog = 120;
    const stages = archiveAlerts(s, now).map((a) => `${a.stage}:${a.level}`);
    expect(stages).toEqual(['sync:error', 'sync:error', 'ingest:error', 'publish:error', 'enrich:warn', 'enrich:warn']);
    const off = healthy();
    off.settings = { ...settings, autoPublish: { ...settings.autoPublish, enabled: false } };
    expect(archiveAlerts(off, now)).toEqual([{ level: 'warn', stage: 'publish', message: '自动发布已关闭，新文档不会进知识库' }]);
  });
});
