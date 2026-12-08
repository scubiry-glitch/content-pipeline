// 知识看板总览（/kb）视图渲染测试
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { GraphLineSummary, KnowledgeGraphData } from './graphModel';
import { KnowledgeOverviewView, qcPercent, type OverviewData } from './KnowledgeOverviewPage';

function line(key: string, over: Partial<GraphLineSummary> = {}): GraphLineSummary {
  return {
    key,
    label: `线 ${key}`,
    subjectIds: ['s1'],
    topicId: null,
    fixed: false,
    facet: null,
    groupIds: [],
    memberCount: 3,
    status: 'active',
    flags: ['active'],
    signal: { count: 3, high: 1, score5: 3, tier: 'mid' },
    content: { qualified: true, reasons: [] },
    ...over,
  };
}

const graph: KnowledgeGraphData = {
  domains: [],
  subjects: [{ id: 's1', name: '江苏银行' }],
  topics: [],
  groups: [],
  lines: [
    line('a/b', { label: '零售转型', flags: ['active', 'anchor_candidate'], signal: { count: 9, high: 5, score5: 4.6, tier: 'high' } }),
    line('c', { label: '旧线', subjectIds: [], flags: ['dirty'] }),
  ],
  diagnostics: { new: 0, active: 1, stable: 0, dirty: 1, split_review: 0, anchor_candidate: 1, archived: 0, okr_candidate: 0 },
  reviewCount: 1,
};

function render(data: OverviewData, extra: Record<string, unknown> = {}) {
  return renderToStaticMarkup(
    React.createElement(MemoryRouter, null, React.createElement(KnowledgeOverviewView, { data, basePath: '/kb', ...extra })),
  );
}

describe('KnowledgeOverviewView', () => {
  it('渲染一句话结论、故事线雷达（链接留在 /kb 内）与诊断入口', () => {
    const html = render({
      graph,
      progress: { meeting: { ingested: 10 }, document: { ingested: 5, archiveRecords: 0, cited: 0, factsDeferred: 0 }, discussion: { ingested: 0, sourceConnected: false } },
      daily: [
        { day: '2026-12-07', meeting: 2, document: 1, discussion: 0 },
        { day: '2026-12-06', meeting: 1, document: 0, discussion: 0 },
      ],
      qc: {
        windowDays: 30,
        latestOverall: 0.82,
        previousOverall: 0.79,
        deltaOverall: 0.03,
        trend: 'improving',
        okDays: 5,
        warnDays: 1,
        failDays: 0,
        series: [
          { day: '2026-12-06', overall: 0.79, status: 'warn' },
          { day: '2026-12-07', overall: 0.82, status: 'ok' },
        ],
      },
    });
    expect(html).toContain('2 条故事线里，1 条强候选等你确认，1 条需要清理');
    expect(html).toContain('href="/kb/storylines/a%2Fb"');
    expect(html).toContain('强候选');
    expect(html).toContain('href="/kb/graph?diag=dirty"');
    expect(html).toContain('未归属主体');
    expect(html).toContain('>15<'); // 已入库合计
    expect(html).toContain('82%');
    expect(html).toContain('流水线正常');
    expect(html).toContain('合计 <strong>4</strong> 份');
    expect(html).toContain('<path d="M0,72');
  });

  it('接口失败时每块各自给出空态，不整页崩溃', () => {
    const html = render(
      { graph: null, progress: null, daily: null, qc: null },
      { errors: { graph: 'boom', daily: 'nope', qc: 'x' } },
    );
    expect(html).toContain('图谱加载失败：boom');
    expect(html).toContain('入库趋势加载失败：nope');
    expect(html).toContain('质检历史加载失败：x');
    expect(html).toContain('知识库还没有可展示的故事线');
  });

  it('qcPercent 兼容 0–1 与 0–100 两种口径', () => {
    expect(qcPercent(0.823)).toBe('82%');
    expect(qcPercent(76)).toBe('76%');
    expect(qcPercent(null)).toBe('—');
  });
});
