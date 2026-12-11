import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { ArchiveOverviewView, type MeetingArchiveStatus } from './ArchiveOverview';

const data: MeetingArchiveStatus = {
  generatedAt: '2026-12-11T00:00:00Z', directory: '/local/会议档案', intervalSeconds: 60,
  bridge: { state: 'unconfigured', message: '尚未配置自动转存', upstreamUrl: '/kb/runs' },
  watcher: { loaded: true, running: false, lastExitStatus: 0 },
  local: { available: false, error: '清单不可读' }, counts: {}, trackedMeetings: 0, meetings: [],
};
describe('会议原件流转', () => {
  it('shows unknown evidence and missing transfer without claiming success', () => {
    const html = renderToStaticMarkup(React.createElement(MemoryRouter, {}, React.createElement(ArchiveOverviewView, { data })));
    expect(html).toContain('尚未配置自动转存');
    expect(html).toContain('清单不可读');
    expect(html).not.toContain('清单文件 0');
  });
  it('renders real meeting links and explains inventory timestamp', () => {
    const html = renderToStaticMarkup(React.createElement(MemoryRouter, {}, React.createElement(ArchiveOverviewView, { data: {
      ...data, local: { available: true, files: 3, pending: 1, retrying: 1, baseline: 2, accepted: 1, reused: 0 },
      meetings: [{ id: 'abc', title: '采购讨论', state: 'succeeded', finishedAt: null }],
    } })));
    expect(html).toContain('/meeting/abc/a');
    expect(html).toContain('无法代表最近扫描时间');
  });
});
