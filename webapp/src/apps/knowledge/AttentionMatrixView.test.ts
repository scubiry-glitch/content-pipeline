// A3.8 战略注意力矩阵：纯展示逻辑与硬编码数据渲染（CLAUDE.md UI 规范：先硬编码验证渲染）。
import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { AttentionMatrixView } from './AttentionMatrixView';
import {
  attentionHeat,
  attentionTier,
  isSingleLineGroup,
  lastActiveText,
  mixSegments,
  share,
  weekHeaders,
  type AttentionData,
  type AttentionLine,
} from './attentionModel';

const weeks = [
  { start: '2026-11-23', end: '2026-11-29' },
  { start: '2026-11-30', end: '2026-12-06' },
  { start: '2026-12-07', end: '2026-12-13' },
];

const line = (key: string, extra: Partial<AttentionLine> = {}): AttentionLine => ({
  key,
  label: 'L-' + key,
  groupId: 'g1',
  status: 'stable',
  dimension: '战略',
  goal: null,
  okr: false,
  contentReady: false,
  weekly: [0, 2, 12],
  mix: [{}, { decision: 2 }, { commitment: 4, tension: 3, document: 5 }],
  recentMix: {},
  total: 40,
  last30: 14,
  prev30: 3,
  last90: 20,
  lastAt: '2026-12-10T00:00:00Z',
  daysSinceLast: 1,
  trend: 'rising',
  future: 0,
  undated: 0,
  flags: ['hot'],
  ...extra,
});

function sample(): AttentionData {
  const a = line('a');
  const b = line('b', { weekly: [3, 0, 0], last30: 0, prev30: 0, trend: 'idle', daysSinceLast: 120, flags: ['dormant'] });
  const solo = line('solo', { groupId: 'g2', label: '美租', weekly: [0, 0, 1], flags: ['cooling', 'date_anomaly'] });
  const stats = { weekly: [3, 2, 12], total: 80, last30: 14, prev30: 3, last90: 23, lastAt: null, daysSinceLast: 1, trend: 'rising' as const, future: 0, undated: 0 };
  return {
    now: '2026-12-11T00:00:00Z',
    weeks,
    groups: [
      { id: 'g1', name: 'O1 房+人', axis: 'knowledge', flagged: 1, ...stats, lines: [a, b] },
      { id: 'g2', name: '美租', axis: 'knowledge', flagged: 1, ...stats, lines: [solo] },
    ],
    unrouted: { ...stats, weekly: [50, 60, 70], last30: 120, recentMix: { commitment: 30, decision: 20 } },
    summary: {
      lines: 3,
      hot: [{ key: 'a', label: 'L-a' }],
      cooling: [{ key: 'solo', label: '美租' }],
      dormant: [{ key: 'b', label: 'L-b' }],
      dateAnomaly: [{ key: 'solo', label: '美租' }],
      last30: { routed: 40, unrouted: 120 },
    },
    rules: { coolingMinTotal: 20, dormantDays: 90, hotMinLast30: 10, hotTop: 3 },
  };
}

const render = (data: AttentionData, collapsed = new Set<string>()) =>
  renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(AttentionMatrixView, {
        data,
        collapsed,
        onToggleGroup: () => {},
        selected: null,
        onSelect: () => {},
      }),
    ),
  );

describe('attentionModel', () => {
  it('热力分档与颜色只用主题变量', () => {
    expect([0, 1, 2, 3, 9, 10, 29, 30].map(attentionTier)).toEqual([0, 1, 1, 2, 2, 3, 3, 4]);
    expect(attentionHeat(0)).toBe('transparent');
    expect(attentionHeat(12)).toContain('var(--kb-accent');
  });

  it('构成条把 9 类合成 5 段，只保留非零段', () => {
    expect(mixSegments({ commitment: 4, tension: 3, counterfactual: 1, document: 5 }).map((s) => [s.id, s.count])).toEqual([
      ['commitment', 4],
      ['open', 4],
      ['material', 5],
    ]);
    expect(mixSegments(undefined)).toEqual([]);
  });

  it('周表头只在月份变化时标月份；最后活跃与占比文案', () => {
    expect(weekHeaders(weeks).map((h) => h.top + '|' + h.day)).toEqual(['11月|23', '|30', '12月|7']);
    expect(lastActiveText(null)).toBe('无日期');
    expect(lastActiveText(0)).toBe('今天');
    expect(lastActiveText(5)).toBe('5 天前');
    expect(share(120, 160)).toBe(75);
    expect(share(1, 0)).toBe(0);
  });
});

describe('AttentionMatrixView 渲染（硬编码数据）', () => {
  it('摘要四块：未挂线占比、热点、冷却、休眠', () => {
    const html = render(sample());
    expect(html).toContain('75% 未挂线');
    expect(html).toContain('已挂线 40 条，未挂线 120 条');
    expect(html).toContain('近 90 天未挂线：');
    expect(html).toContain('决议 20，承诺 30');
    expect(html).toContain('L-a');
    expect(html).toContain('L-b');
  });

  it('多线分组有分组头，单线分组直接一行并带分组名；未挂线单独一行', () => {
    const data = sample();
    expect(isSingleLineGroup(data.groups[1])).toBe(true);
    const html = render(data);
    expect(html).toContain('O1 房+人');
    expect(html).toContain('2 条线');
    expect(html).toContain('1 条线需关注');
    expect(html).toContain('未挂线材料');
    expect(html).toContain('/kb/storylines/a');
    expect(html).toContain('热点');
    expect(html).toContain('休眠');
    expect(html).toContain('日期异常');
    expect(html).toContain('↑ 升温');
  });

  it('折叠分组后不再渲染其下的线', () => {
    const html = render(sample(), new Set(['g1']));
    expect(html).not.toContain('/kb/storylines/a');
    expect(html).toContain('O1 房+人');
  });

  it('没有故事线时如实显示空态', () => {
    const html = render({ ...sample(), groups: [] });
    expect(html).toContain('当前范围还没有故事线');
  });
});
