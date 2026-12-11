import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ExternalSchedulesView } from './ExternalSchedulesSection';
describe('cross-source schedule overview', () => {
  it('keeps scheduling success separate from a partial content receipt and unknown timestamps', () => {
    const html = renderToStaticMarkup(React.createElement(ExternalSchedulesView, { data: {
      observedAt: '2026-12-11T00:00:00Z', errors: ['读取异常'],
      tasks: [{ id: 'test', title: '质检', source: 't3', enabled: true, schedule: '{"type":"fixed_time","timeOfDay":"15:10"}', nextRunAt: null, lastRunAt: null, status: 'succeeded', runCount: 2 }],
      receipts: [{ id: 'r', title: '裁定', at: null, status: 'partial', counts: { errors: 1 } }],
    } }));
    expect(html).toContain('每日 15:10');
    expect(html).toContain('执行成功');
    expect(html).toContain('含失败项');
    expect(html).toContain('未提供');
    expect(html).toContain('读取异常');
  });
});
