import React from 'react';
import { create } from 'react-test-renderer';
import { expect, it } from 'vitest';
import { ArchiveChainView, ago, type ArchiveStatus } from '../src/apps/knowledge/ArchiveChainSection';

const status: ArchiveStatus = {
  generatedAt: '2026-12-10T08:00:00Z',
  settings: { revision: 3, autoPublish: { enabled: true, minSignalTier: 'low' }, enrichment: { enabled: true, dailyAt: '03:00', maxPerRun: 50 }, ingestIntervalMinutes: 30, holds: 69 },
  sync: { logUpdatedAt: '2026-12-10T07:55:00Z', sources: [{ domain: '99wiki', channel: 'wechat', sourceFiles: 49, published: 0, downloaded: 0 }] },
  jobs: [{ label: 'l', stage: 'publish', name: '自动发布', loaded: true, running: false, lastExitStatus: 0 }],
  records: [{ domain: '99wiki', total: 1012, extracted: 1000, extractFailed: 12, new24h: 30, new7d: 40, enriched: 990, enrichBacklog: 10, latestSeen: null, latestEnriched: null }],
  runs: [{ mode: 'enrich', status: 'success', startedAt: '2026-12-10T07:00:00Z', scanned: 203, inserted: 0, extracted: 202, failed: 1, errors: [] }],
  failures24h: [],
  publish: [{ domain: '99wiki', workspace: '99wiki', workspaceExists: true, lastRun: { status: 'succeeded', startedAt: '2026-12-10T07:37:00Z', counts: { created: 26, refreshed: 84, held: 34 } }, unpublished: 0, pendingRefresh: 22 }],
  alerts: [{ level: 'error', stage: 'sync', message: '原件同步超过 45 分钟没有运行' }],
};

it('四段卡片：异常段标红并列出告警，数字来自接口', () => {
  const text = JSON.stringify(create(<ArchiveChainView status={status} />).toJSON());
  expect(text).toContain('1 项异常');
  expect(text).toContain('原件同步超过 45 分钟没有运行');
  expect(text).toContain('99wiki / wechat');
  expect(text).toContain('新增 ');
  expect(text).toContain('202');
  expect(text).toContain('990');
});

it('相对时间', () => {
  const now = new Date('2026-12-10T08:00:00Z').getTime();
  expect(ago(null, now)).toBe('从未');
  expect(ago('2026-12-10T07:30:00Z', now)).toBe('30 分钟前');
  expect(ago('2026-12-09T08:00:00Z', now)).toBe('24 小时前');
});
