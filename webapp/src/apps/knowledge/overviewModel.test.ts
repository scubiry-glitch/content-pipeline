// 知识看板总览（/kb）纯计算模型测试
import { describe, it, expect } from 'vitest';
import {
  diagnosticTiles,
  overviewHeadline,
  ingestTotals,
  sparkPath,
} from './overviewModel';

const diagnostics = { new: 1, active: 2, stable: 0, dirty: 3, split_review: 1, anchor_candidate: 2, archived: 1, okr_candidate: 0 };

describe('diagnosticTiles', () => {
  it('8 类诊断全部列出并带计数，需处理的类标 attention', () => {
    const tiles = diagnosticTiles({ diagnostics });
    expect(tiles).toHaveLength(8);
    expect(tiles.find((t) => t.key === 'dirty')).toMatchObject({ count: 3, attention: true });
    expect(tiles.find((t) => t.key === 'stable')).toMatchObject({ count: 0, attention: false });
  });
});

describe('overviewHeadline', () => {
  it('展示故事线总量和活跃数，不累加可能重叠的诊断标记', () => {
    const h = overviewHeadline({ lineCount: 3, diagnostics });
    expect(h).toBe('3 条故事线 · 2 条活跃 · 1 条已归档');
  });
  it('没有归档时省略归档，空数据不补全统计', () => {
    const g = { lineCount: 1, diagnostics: { ...diagnostics, active: 1, archived: 0 } };
    expect(overviewHeadline(g)).toBe('1 条故事线 · 1 条活跃');
    expect(overviewHeadline(null)).toBe('知识库还没有可展示的故事线');
  });
});

describe('ingestTotals', () => {
  it('按日升序汇总三类来源，并给出合计与峰值', () => {
    const r = ingestTotals([
      { day: '2026-12-02', meeting: 1, document: 4, discussion: 0 },
      { day: '2026-12-01', meeting: 2, document: 0, discussion: 1 },
    ]);
    expect(r.days.map((d) => d.day)).toEqual(['2026-12-01', '2026-12-02']);
    expect(r.days[1].total).toBe(5);
    expect(r).toMatchObject({ total: 8, peak: 5 });
  });
});

describe('sparkPath', () => {
  it('把数值序列映射成 SVG 折线，跳过空值；少于 2 个点返回空串', () => {
    expect(sparkPath([50, null, 100], 100, 20)).toBe('M0,20 L100,0');
    expect(sparkPath([80], 100, 20)).toBe('');
  });
});
