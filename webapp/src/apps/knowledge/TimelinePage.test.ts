// A3.5 知识时间轴（泳道 × 真实时间 × 因果箭头 + 时间链）组件与布局单测
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildTimelineLayout,
  extractTimeChains,
  type KnowledgeTimelineData,
} from './timelineModel';
import { TimelineCanvasView } from './TimelineCanvasView';

function sampleTimeline(): KnowledgeTimelineData {
  return {
    lanes: [
      { key: 'line-1', label: '江苏银行合作' },
      { key: 'line-empty', label: '无事件泳道' },
    ],
    events: [
      { key: 'meeting_question:q1', kind: 'meeting_question', id: 'q1', title: '首次提出资金合作', at: '2026-10-01T00:00:00Z', lineKeys: ['line-1'] },
      { key: 'document:d1', kind: 'document', id: 'd1', title: '合作协议初稿', at: '2026-10-15T00:00:00Z', lineKeys: ['line-1'] },
      { key: 'document:d2', kind: 'document', id: 'd2', title: '正式签约公告', at: '2026-11-01T00:00:00Z', lineKeys: ['line-1'] },
    ],
    undated: [
      { key: 'document:d3', kind: 'document', id: 'd3', title: '无日期参考资料', at: null, lineKeys: ['line-1'] },
    ],
    edges: [
      { from: 'meeting_question:q1', to: 'document:d1', lineKey: 'line-1', gapDays: 14 },
      { from: 'document:d1', to: 'document:d2', lineKey: 'line-1', gapDays: 17 },
    ],
  };
}

describe('A3.5 时间轴布局与时间链提取', () => {
  it('按真实时间线性映射横坐标，自动过滤空泳道并保留因果箭头坐标', () => {
    const layout = buildTimelineLayout(sampleTimeline(), { query: '', source: '' });
    expect(layout.lanes).toHaveLength(1);
    expect(layout.lanes[0].key).toBe('line-1');
    expect(layout.lanes[0].nodes).toHaveLength(3);
    // 按时间单调递增的 x 坐标
    const xs = layout.lanes[0].nodes.map((n) => n.xPct);
    expect(xs[0]).toBe(0);
    expect(xs[2]).toBe(100);
    expect(xs[1]).toBeGreaterThan(xs[0]);
    expect(xs[1]).toBeLessThan(xs[2]);
    // 2 条因果箭头均映射到真实起止坐标
    expect(layout.lanes[0].arrows).toHaveLength(2);
    expect(layout.lanes[0].arrows[0].fromX).toBeLessThan(layout.lanes[0].arrows[0].toX);
    expect(layout.undatedCount).toBe(1);
  });

  it('extractTimeChains 将连通的因果边串联为有序时间链', () => {
    const chains = extractTimeChains(sampleTimeline());
    expect(chains).toHaveLength(1);
    expect(chains[0].lineKey).toBe('line-1');
    expect(chains[0].steps.map((s) => s.id)).toEqual(['q1', 'd1', 'd2']);
  });
});

describe('A3.5 TimelineCanvasView 组件渲染', () => {
  it('渲染泳道、真实日期刻度、SVG 因果箭头与无日期诚实分区', () => {
    const data = sampleTimeline();
    const layout = buildTimelineLayout(data, { query: '', source: '' });
    const chains = extractTimeChains(data);
    const html = renderToStaticMarkup(
      React.createElement(TimelineCanvasView, {
        layout,
        chains,
        undated: data.undated,
        mode: 'axis',
      }),
    );
    expect(html).toContain('江苏银行合作');
    expect(html).toContain('首次提出资金合作');
    expect(html).toContain('正式签约公告');
    expect(html).toContain('<svg');
    expect(html).toContain('marker-end="url(#tl-arrow)"');
    expect(html).toContain('无日期参考资料');
  });
});
