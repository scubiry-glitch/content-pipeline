// A3.7 透视矩阵瘦身：覆盖度、时间分桶、去重节点计数、证据样本、未挂线计数。
import { describe, expect, it } from 'vitest';
import { sourceKey } from '../../../src/modules/content-library/storylines/aggregation.js';
import {
  EARLIER_BUCKET,
  FUTURE_BUCKET,
  PIVOT_SAMPLE_LIMIT,
  knowledgePivot,
} from '../../../src/modules/content-library/views/pivot.js';
import type { KnowledgeProjection } from '../../../src/modules/content-library/views/projection.js';

type NodeInput = { id: string; kind?: string; at: string | null; signalType?: string | null; lines: string[] };

function projection(nodes: NodeInput[], lineStatus: Record<string, string> = {}): KnowledgeProjection {
  const full = nodes.map((n) => ({
    id: n.id,
    kind: n.kind ?? 'meeting_signal',
    title: 'T-' + n.id,
    at: n.at,
    subjects: [],
    signalTier: null,
    pinned: false,
    facets: [],
    signalType: n.signalType ?? null,
    scopeIds: [],
    parties: [],
    groupId: null,
    confidentiality: null,
    lineKeys: n.lines,
    reviewReason: null,
  }));
  const lineKeys = [...new Set(nodes.flatMap((n) => n.lines))];
  const lines = lineKeys.map((key) => ({
    key,
    label: 'L-' + key,
    subjectIds: ['s1'],
    topicId: null,
    groupIds: [],
    status: lineStatus[key] ?? 'stable',
    members: full.filter((n) => n.lineKeys.includes(key)).map((n) => ({ kind: n.kind, id: n.id })),
  }));
  return {
    lines,
    nodes: full,
    nodeByKey: new Map(full.map((n) => [sourceKey(n), n])),
    groups: [],
    subjects: [{ id: 's1', name: '主体一' }],
    topics: [],
    domains: [],
    meta: () => ({}),
  } as unknown as KnowledgeProjection;
}

const now = new Date('2026-12-11T00:00:00Z');

describe('knowledgePivot · A3.7', () => {
  it('时间维度只展开窗口内的月份，更早与未来日期各成一桶', () => {
    const p = projection([
      { id: 'a', at: '2026-12-01', lines: ['x'] },
      { id: 'b', at: '2026-01-05', lines: ['x'] },
      { id: 'c', at: '2025-12-31', lines: ['x'] },
      { id: 'd', at: '2018-04-01', lines: ['x'] },
      { id: 'e', at: '2027-01-02', lines: ['x'] },
    ]);
    const { data } = knowledgePivot(p, 'storyline', 'month', { now, months: 12 });
    expect(data.cols.map((c) => c.id)).toEqual([EARLIER_BUCKET, '2026-01', '2026-12', FUTURE_BUCKET]);
    expect(data.cols.find((c) => c.id === EARLIER_BUCKET)!.total).toBe(2);
    const all = knowledgePivot(p, 'storyline', 'month', { now, months: 0 }).data;
    expect(all.cols).toHaveLength(5);
    expect(all.cols.some((c) => c.id.startsWith('~'))).toBe(false);
  });

  it('季度按 ceil(months/3) 个季度展开', () => {
    const p = projection([
      { id: 'a', at: '2026-10-01', lines: ['x'] },
      { id: 'b', at: '2026-01-01', lines: ['x'] },
      { id: 'c', at: '2025-12-01', lines: ['x'] },
    ]);
    const { data } = knowledgePivot(p, 'storyline', 'quarter', { now, months: 12 });
    expect(data.cols.map((c) => c.id)).toEqual([EARLIER_BUCKET, '2026-Q1', '2026-Q4']);
  });

  it('同一节点挂两条线：配对计 2 次，去重节点计 1 次', () => {
    const p = projection([
      { id: 'a', at: '2026-11-01', signalType: 'decision', lines: ['x', 'y'] },
      { id: 'b', at: '2026-11-02', signalType: 'decision', lines: ['x'] },
    ]);
    const { data } = knowledgePivot(p, 'signalType', 'month', { now });
    expect(data.cells).toHaveLength(1);
    expect(data.cells[0]).toMatchObject({ count: 3, nodes: 2 });
    expect(data.rows[0]).toMatchObject({ id: 'decision', label: '决议', total: 3, nodes: 2 });
    expect(data.grandTotal).toBe(3);
    expect(data.nodeCount).toBe(2);
  });

  it('每格带回按时间倒序的有限证据样本', () => {
    const p = projection(
      Array.from({ length: PIVOT_SAMPLE_LIMIT + 3 }, (_, i) => ({
        id: 'n' + i,
        at: `2026-11-${String(i + 1).padStart(2, '0')}`,
        lines: ['x'],
      })),
    );
    const cell = knowledgePivot(p, 'storyline', 'month', { now }).data.cells[0];
    expect(cell.samples).toHaveLength(PIVOT_SAMPLE_LIMIT);
    expect(cell.samples[0]).toMatchObject({ id: 'n10', kind: 'meeting_signal', title: 'T-n10' });
  });

  it('返回各维度覆盖度与未挂线材料数，并支持线状态维度', () => {
    const p = projection(
      [
        { id: 'a', at: '2026-11-01', signalType: 'commitment', lines: ['x'] },
        { id: 'b', at: null, kind: 'document', lines: ['y'] },
        { id: 'c', at: '2026-11-01', lines: [] },
      ],
      { x: 'active' },
    );
    const { data } = knowledgePivot(p, 'lineStatus', 'nodeType', { now });
    expect(data.unroutedNodes).toBe(1);
    expect(data.coverage.signalType).toEqual({ values: 1, pairs: 1 });
    expect(data.coverage.month).toEqual({ values: 1, pairs: 1 });
    expect(data.coverage.people).toEqual({ values: 0, pairs: 0 });
    expect(data.coverage.storyline).toEqual({ values: 2, pairs: 2 });
    expect(data.rows.map((r) => r.label)).toEqual(['活跃', '稳定']);
  });
});
