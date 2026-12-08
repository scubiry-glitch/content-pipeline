// 知识看板总览（/kb）纯计算模型测试
import { describe, it, expect } from 'vitest';
import type { GraphLineSummary, KnowledgeGraphData } from './graphModel';
import {
  topStorylines,
  subjectDistribution,
  diagnosticTiles,
  overviewHeadline,
  ingestTotals,
  sparkPath,
} from './overviewModel';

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

function graph(lines: GraphLineSummary[]): KnowledgeGraphData {
  return {
    domains: [],
    subjects: [{ id: 's1', name: '江苏银行' }, { id: 's2', name: '贵阳旅居' }],
    topics: [],
    groups: [],
    lines,
    diagnostics: { new: 1, active: 2, stable: 0, dirty: 3, split_review: 1, anchor_candidate: 2, archived: 1, okr_candidate: 0 },
    reviewCount: 4,
  };
}

describe('topStorylines', () => {
  it('按信号分、成员数排序，排除已归档，取前 n 条', () => {
    const lines = [
      line('a', { signal: { count: 1, high: 0, score5: 2, tier: 'low' } }),
      line('b', { signal: { count: 9, high: 4, score5: 5, tier: 'high' }, memberCount: 2 }),
      line('c', { signal: { count: 9, high: 4, score5: 5, tier: 'high' }, memberCount: 8 }),
      line('z', { status: 'archived', flags: ['archived'], signal: { count: 9, high: 9, score5: 5, tier: 'high' } }),
    ];
    expect(topStorylines(lines, 2).map((l) => l.key)).toEqual(['c', 'b']);
  });
});

describe('subjectDistribution', () => {
  it('按主体统计故事线并按信号档拆分，未归属主体单列，按总数降序', () => {
    const g = graph([
      line('a', { subjectIds: ['s2'], signal: { count: 1, high: 1, score5: 5, tier: 'high' } }),
      line('b', { subjectIds: ['s2'] }),
      line('c', { subjectIds: ['s1'], signal: { count: 1, high: 0, score5: 1, tier: 'low' } }),
      line('d', { subjectIds: [] }),
    ]);
    const rows = subjectDistribution(g, 5);
    expect(rows[0]).toMatchObject({ name: '贵阳旅居', high: 1, mid: 1, low: 0, total: 2 });
    expect(rows.map((r) => r.name)).toEqual(['贵阳旅居', '江苏银行', '未归属主体']);
  });
});

describe('diagnosticTiles', () => {
  it('8 类诊断全部列出并带计数，需处理的类标 attention', () => {
    const tiles = diagnosticTiles(graph([]));
    expect(tiles).toHaveLength(8);
    expect(tiles.find((t) => t.key === 'dirty')).toMatchObject({ count: 3, attention: true });
    expect(tiles.find((t) => t.key === 'stable')).toMatchObject({ count: 0, attention: false });
  });
});

describe('overviewHeadline', () => {
  it('优先说出待你处理的事：强候选、脏归属、疑似分裂', () => {
    const h = overviewHeadline(graph([line('a'), line('b')]));
    expect(h).toContain('2 条故事线');
    expect(h).toContain('2 条强候选');
    expect(h).toContain('4 条需要清理');
  });
  it('没有待办时给出平稳结论；没有数据时给出空状态', () => {
    const g = graph([line('a')]);
    g.diagnostics = { new: 0, active: 1, stable: 0, dirty: 0, split_review: 0, anchor_candidate: 0, archived: 0, okr_candidate: 0 };
    expect(overviewHeadline(g)).toContain('没有待你处理');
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
