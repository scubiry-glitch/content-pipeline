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

const healthy: OverviewData = {
  graph: {
    ...graph,
    lines: [line('b'), line('a', { memberCount: 6 })],
    diagnostics: { ...graph.diagnostics, active: 2, dirty: 0, anchor_candidate: 0 },
    reviewCount: 0,
  },
  progress: {
    meeting: { ingested: 10 },
    document: { ingested: 5, archiveRecords: 0, cited: 0, factsDeferred: 0 },
    discussion: { ingested: 0, sourceConnected: false },
  },
  daily: [],
  hasIngestFailures: false,
  qc: {
    windowDays: 30, latestOverall: 84, previousOverall: 83, deltaOverall: 1, trend: 'stable',
    okDays: 1, warnDays: 0, failDays: 0,
    series: [{ day: '2026-12-07', overall: 84, status: 'ok' }],
  },
};

describe('KnowledgeOverviewView', () => {
  it('正常时先读重点故事线，保留全部故事线入口和折叠的诊断与趋势', () => {
    const html = render({ ...healthy, graph: {
      ...healthy.graph!,
      lines: [...healthy.graph!.lines, line('c'), line('d')],
      diagnostics: { ...healthy.graph!.diagnostics, active: 4 },
    } });
    expect(html).toContain('重点故事线');
    expect(html).toContain('按信号分排序');
    expect(html).not.toContain('最近的故事线');
    expect(html).toContain('href="/kb/storylines"');
    expect(html).toContain('线 a');
    expect(html.indexOf('线 a')).toBeLessThan(html.indexOf('线 b'));
    expect(html).toContain('线 c');
    expect(html).not.toContain('线 d');
    expect(html).toContain('4 条活跃');
    expect(html.indexOf('线 b')).toBeLessThan(html.indexOf('知识库状态'));
    expect(html).toContain('暂无待处理项');
    expect(html).not.toContain('需要关注');
    expect(html).toContain('+1 分');
    expect(html).not.toContain('+100%');
    expect(html.match(/<details\b/g)).toHaveLength(2);
    expect(html).not.toMatch(/<details[^>]*\bopen/);
    expect(html).toMatch(/<summary[^>]*>[^]*?图谱诊断与主体分布/);
    expect(html).toMatch(/<summary[^>]*>[^]*?入库与质检趋势/);
  });

  it('将需确认的诊断入口置顶，保留故事线深链、质检与入库图表', () => {
    const html = render({
      ...healthy,
      graph,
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
    expect(html).toContain('2 条故事线');
    expect(html).toContain('需要关注');
    expect(html).toContain('1 份来源待复核');
    expect(html).toContain('href="/kb/storylines/a%2Fb"');
    expect(html).toContain('强候选');
    expect(html).toContain('href="/kb/graph?diag=dirty"');
    expect(html.indexOf('href="/kb/graph?diag=dirty"')).toBeLessThan(html.indexOf('零售转型'));
    expect(html.indexOf('href="/kb/graph?diag=anchor_candidate"')).toBeLessThan(html.indexOf('零售转型'));
    expect(html).not.toContain('暂无待处理项');
    expect(html).toContain('未归属主体');
    expect(html).toContain('>15<'); // 已入库合计
    expect(html).toContain('82%');
    expect(html).toContain('质检正常');
    expect(html).toContain('合计 <strong>4</strong> 份');
    expect(html).toContain('<path d="M0,72');
  });

  it.each(['warn', 'fail'])('质检 %s 和入库失败优先显示，不把失败接口的一页当总量', status => {
    const html = render({
      ...healthy, hasIngestFailures: true,
      qc: { ...healthy.qc!, series: [{ day: '2026-12-07', overall: 63, status }] },
    });
    const actions = html.slice(0, html.indexOf('线 a'));
    expect(actions).toContain('href="/kb/qc"');
    expect(actions).toContain(status === 'warn' ? '质检预警' : '质检失败');
    expect(actions).toContain('href="/kb/ingest"');
    expect(actions).toContain('查看入库失败');
    expect(actions).not.toContain('1 项');
    expect(html).not.toContain('暂无待处理项');
  });

  it('接口失败时不误报无数据、不展示后端错误细节', () => {
    const html = render(
      { graph: null, progress: null, daily: null, qc: null },
      { errors: { graph: 'boom', daily: 'nope', qc: 'x' }, onRetry: () => {} },
    );
    expect(html).toContain('图谱加载失败');
    expect(html).toContain('入库趋势加载失败');
    expect(html).toContain('质检历史加载失败');
    expect(html).toContain('重试');
    expect(html).not.toMatch(/boom|nope|暂无待处理项|还没有可展示的故事线/);
  });

  it('最新质检如没有得分，不把历史分数或分差放在本次失败旁', () => {
    const html = render({ ...healthy, qc: {
      ...healthy.qc!, series: [...healthy.qc!.series, { day: '2026-12-08', status: 'fail', overall: null }],
    } });
    const state = html.slice(html.indexOf('知识库状态'), html.indexOf('<details'));
    expect(state).toContain('质检失败');
    expect(state).toContain('2026-12-08');
    expect(state).not.toMatch(/84%|\+1 分/);
  });

  it('区分无记录与仅有归档，提供从入库或图谱开始的路径', () => {
    const empty = render({ ...healthy, graph: { ...healthy.graph!, lines: [] } });
    expect(empty).toContain('还没有故事线');
    expect(empty).toContain('查看入库进度');
    const archived = render({ ...healthy, graph: {
      ...healthy.graph!, lines: [line('归档记录', { status: 'archived', flags: ['archived'] })],
    } });
    expect(archived).not.toContain('线 归档记录');
    expect(archived).toContain('故事线均已归档');
    expect(archived).toContain('href="/kb/graph?diag=archived"');
  });

  it('入库异常状态未知或未有质检时，保留已加载内容且不给出全局正常结论', () => {
    const html = render({ ...healthy, hasIngestFailures: null }, { errors: { hasIngestFailures: 'internal' } });
    expect(html).toContain('线 a');
    expect(html).toContain('暂时无法核实入库失败项');
    expect(html).not.toMatch(/暂无待处理项|internal/);
    const noQc = render({ ...healthy, qc: { ...healthy.qc!, series: [], latestOverall: null } });
    expect(noQc).toContain('还没有质检记录');
    expect(noQc).not.toMatch(/质检正常|暂无待处理项/);
  });

  it('qcPercent 兼容 0–1 与 0–100 两种口径', () => {
    expect(qcPercent(0.823)).toBe('82%');
    expect(qcPercent(76)).toBe('76%');
    expect(qcPercent(null)).toBe('—');
  });
});
