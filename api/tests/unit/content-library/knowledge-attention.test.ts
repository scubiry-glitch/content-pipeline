// A3.8 战略注意力矩阵：周分桶、趋势、热点 / 冷却 / 休眠 / 日期异常判定、分组去重、下钻。
import { describe, expect, it } from 'vitest';
import { sourceKey } from '../../../src/modules/content-library/storylines/aggregation.js';
import {
  attentionTrend,
  attentionWeeks,
  knowledgeAttention,
  knowledgeAttentionEvidence,
} from '../../../src/modules/content-library/views/attention.js';
import type { KnowledgeProjection } from '../../../src/modules/content-library/views/projection.js';

// 2026-12-11 是周五；本周一为 2026-12-07。
const now = new Date('2026-12-11T12:00:00Z');
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();

type N = { id: string; at: string | null; lines: string[]; kind?: string; signalType?: string };

function projection(nodes: N[], groups: Array<{ id: string; name: string; lines: string[] }> = []): KnowledgeProjection {
  const full = nodes.map((n) => ({
    id: n.id,
    kind: n.kind ?? 'meeting_signal',
    title: 'T-' + n.id,
    at: n.at,
    signalType: n.signalType ?? (n.kind && n.kind !== 'meeting_signal' ? null : 'decision'),
    lineKeys: n.lines,
  }));
  const keys = [...new Set(nodes.flatMap((n) => n.lines))];
  return {
    lines: keys.map((key) => ({
      key,
      label: 'L-' + key,
      status: 'stable',
      okrMatches: [],
      content: { qualified: false, reasons: [] },
      members: full.filter((n) => n.lineKeys.includes(key)).map((n) => ({ kind: n.kind, id: n.id })),
    })),
    nodes: full,
    nodeByKey: new Map(full.map((n) => [sourceKey(n), n])),
    groups: groups.map((g) => ({ ...g, axis: 'knowledge' })),
    routeDimensions: new Map([['a', '战略']]),
    routeGoals: new Map(),
    meta: () => ({}),
  } as unknown as KnowledgeProjection;
}

const many = (prefix: string, count: number, at: (i: number) => string, line: string): N[] =>
  Array.from({ length: count }, (_, i) => ({ id: prefix + i, at: at(i), lines: [line] }));

describe('attentionWeeks / attentionTrend', () => {
  it('最后一周是本周（周一起），按时间先后排列', () => {
    const w = attentionWeeks(now, 3);
    expect(w).toEqual([
      { start: '2026-11-23', end: '2026-11-29' },
      { start: '2026-11-30', end: '2026-12-06' },
      { start: '2026-12-07', end: '2026-12-13' },
    ]);
  });

  it('趋势：翻 1.5 倍升温、跌一半降温、都为 0 为无动静', () => {
    expect(attentionTrend(0, 0)).toBe('idle');
    expect(attentionTrend(6, 4)).toBe('rising');
    expect(attentionTrend(2, 0)).toBe('flat');
    expect(attentionTrend(2, 4)).toBe('falling');
    expect(attentionTrend(4, 4)).toBe('flat');
  });
});

describe('knowledgeAttention', () => {
  it('周格子、近 30 / 前 30 / 近 90 天和最后活跃按节点日期计算', () => {
    const p = projection([
      { id: 'a', at: daysAgo(1), lines: ['a'] },
      { id: 'b', at: daysAgo(8), lines: ['a'] },
      { id: 'c', at: daysAgo(40), lines: ['a'] },
      { id: 'd', at: daysAgo(400), lines: ['a'] },
      { id: 'e', at: null, lines: ['a'] },
    ]);
    const { data } = knowledgeAttention(p, { now, weeks: 12 });
    const line = data.groups[0].lines[0];
    expect(line.weekly.at(-1)).toBe(1);
    expect(line.weekly.at(-2)).toBe(1);
    expect(line.weekly.reduce((a, b) => a + b, 0)).toBe(3);
    expect(line).toMatchObject({ total: 5, last30: 2, prev30: 1, last90: 3, undated: 1, daysSinceLast: 1, dimension: '战略' });
    expect(line.mix.at(-1)).toEqual({ decision: 1 });
  });

  it('热点取近 30 天前 3 且 ≥10；冷却为累计 ≥20 但近 30 天为 0；休眠为 90 天无证据', () => {
    const p = projection([
      ...many('h', 12, (i) => daysAgo(i + 1), 'hot'),
      ...many('c', 25, (i) => daysAgo(40 + i), 'cool'),
      ...many('d', 30, (i) => daysAgo(100 + i), 'dormant'),
      { id: 'f', at: daysAgo(-30), lines: ['hot'] },
    ]);
    const { data } = knowledgeAttention(p, { now });
    const flags = Object.fromEntries(data.groups.flatMap((g) => g.lines).map((l) => [l.key, l.flags]));
    expect(flags.hot).toEqual(['hot', 'date_anomaly']);
    expect(flags.cool).toEqual(['cooling']);
    expect(flags.dormant).toEqual(['dormant']);
    expect(data.summary.hot.map((l) => l.key)).toEqual(['hot']);
    expect(data.summary.dateAnomaly.map((l) => l.key)).toEqual(['hot']);
  });

  it('分组按节点去重汇总，未分组的线进「未分组」，未挂线材料单列', () => {
    const p = projection(
      [
        { id: 'x', at: daysAgo(2), lines: ['a', 'b'] },
        { id: 'y', at: daysAgo(3), lines: ['b'] },
        { id: 'z', at: daysAgo(3), lines: ['c'] },
        { id: 'u', at: daysAgo(5), lines: [] },
      ],
      [{ id: 'g1', name: 'O1', lines: ['a', 'b'] }],
    );
    const { data } = knowledgeAttention(p, { now });
    const g1 = data.groups.find((g) => g.id === 'g1')!;
    expect(g1.last30).toBe(2);
    expect(g1.lines.map((l) => l.key)).toEqual(['b', 'a']);
    expect(data.groups.find((g) => g.id === null)!.name).toBe('未分组');
    expect(data.unrouted).toMatchObject({ total: 1, last30: 1 });
    expect(data.summary.last30).toEqual({ routed: 3, unrouted: 1 });
  });
});

describe('knowledgeAttentionEvidence', () => {
  it('按线 / 分组 / 未挂线与日期区间下钻，倒序返回', () => {
    const p = projection(
      [
        { id: 'x', at: '2026-12-08T00:00:00Z', lines: ['a'] },
        { id: 'y', at: '2026-12-01T00:00:00Z', lines: ['a', 'b'] },
        { id: 'u', at: '2026-12-09T00:00:00Z', lines: [] },
      ],
      [{ id: 'g1', name: 'O1', lines: ['a', 'b'] }],
    );
    const week = knowledgeAttentionEvidence(p, { line: 'a', from: '2026-12-07', to: '2026-12-13' }).data;
    expect(week.items.map((n) => n.id)).toEqual(['x']);
    const group = knowledgeAttentionEvidence(p, { group: 'g1' }).data;
    expect(group).toMatchObject({ total: 2 });
    expect(group.items.map((n) => n.id)).toEqual(['x', 'y']);
    expect(knowledgeAttentionEvidence(p, { unrouted: true }).data.items.map((n) => n.id)).toEqual(['u']);
  });
});
