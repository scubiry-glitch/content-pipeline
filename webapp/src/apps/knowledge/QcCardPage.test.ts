// 流水线体检卡：近 30 天历史摘要在 /kb 新壳里画成走势图，旧路由保留文字摘要
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { QcHistorySummary } from './knowledgeApi';
import { QcHistoryPanel, QcScoreCell } from './QcCardPage';

const history: QcHistorySummary = {
  windowDays: 3,
  latestOverall: 0.82,
  previousOverall: 0.79,
  deltaOverall: 0.03,
  trend: 'improving',
  okDays: 2,
  warnDays: 1,
  failDays: 0,
  series: [
    { day: '2026-12-06', overall: 0.79, status: 'warn' },
    { day: '2026-12-07', overall: 0.8, status: 'ok' },
    { day: '2026-12-08', overall: 0.82, status: 'ok' },
  ],
};

describe('QcHistoryPanel', () => {
  it('studio：走势图 + 趋势标签 + 正常 / 预警 / 失败天数', () => {
    const html = renderToStaticMarkup(React.createElement(QcHistoryPanel, { history, variant: 'studio' }));
    expect(html).toContain('kb-spark');
    expect(html).toContain('近 3 天走势');
    expect(html).toContain('上升');
    expect(html).toContain('82%');
    expect(html).toContain('预警 1 天');
  });

  it('classic：保留原来的一行文字摘要', () => {
    const html = renderToStaticMarkup(React.createElement(QcHistoryPanel, { history, variant: 'classic' }));
    expect(html).toContain('样本天数：3 天');
    expect(html).not.toContain('kb-spark');
  });
});

describe('QcScoreCell', () => {
  it('studio 用状态底色块，classic 只给文字色', () => {
    const studio = renderToStaticMarkup(React.createElement(QcScoreCell, { score: 72, status: 'warn', variant: 'studio' }));
    expect(studio).toContain('kb-qc-cell');
    expect(studio).toContain('is-warn');
    const classic = renderToStaticMarkup(React.createElement(QcScoreCell, { score: 72, status: 'warn', variant: 'classic' }));
    expect(classic).not.toContain('kb-qc-cell');
    expect(classic).toContain('72');
  });
});
