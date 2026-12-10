import { sourceKey } from '../storylines/aggregation.js';
import { SIGNAL_TYPE_LABEL } from '../storylines/signals.js';
import type { DimensionValue, KnowledgeProjection, KnowledgeLine, KnowledgeNode } from './projection.js';

export const pivotDimensions = [
  'domain',
  'subject',
  'topic',
  'storyline',
  'nodeType',
  'signalTier',
  'signalType',
  'lineStatus',
  'month',
  'quarter',
  'people',
  'projects',
  'knowledge',
  'program',
  'party',
  'city',
  'groupTag',
  'confidential',
  'pinned',
] as const;
export type PivotDimension = (typeof pivotDimensions)[number];

/** 时间维度的两个兜底桶：窗口之前的材料并成「更早」，晚于当前周期的日期单列为异常。 */
export const EARLIER_BUCKET = '~earlier';
export const FUTURE_BUCKET = '~future';
/** 每格最多带回的证据样本数（按时间倒序），供页面下钻。 */
export const PIVOT_SAMPLE_LIMIT = 8;

const LINE_STATUS_LABEL: Record<string, string> = {
  active: '活跃',
  stable: '稳定',
  new: '新线',
  dirty: '待清理',
  split_review: '疑似拆分',
  anchor_candidate: '锚点候选',
  archived: '已归档',
};

export interface PivotOptions {
  now?: Date;
  /** 时间维度展开的月数；0 表示不分桶、全部展开。季度按 ceil(months/3) 个季度展开。 */
  months?: number;
}

interface Sample {
  id: string;
  kind: KnowledgeNode['kind'];
  title: string;
  at: string | null;
}

const monthIndex = (d: Date) => d.getUTCFullYear() * 12 + d.getUTCMonth();

export function knowledgePivot(
  p: KnowledgeProjection,
  row: PivotDimension,
  col: PivotDimension,
  opts: PivotOptions = {},
) {
  const now = opts.now ?? new Date();
  const months = Math.max(0, Math.floor(opts.months ?? 12));
  const groups = new Map(p.groups.map((g) => [g.id, g]));
  const labels = new Map([
    ...p.subjects.map((s) => [s.id, s.name] as const),
    ...p.topics.map((t) => [t.id, t.label] as const),
  ]);
  const named = (ids: string[]): DimensionValue[] =>
    [...new Set(ids)].map((id) => ({ id, label: labels.get(id) ?? id }));
  const plain = (s: string | null | undefined) => (s ? [{ id: s, label: s }] : []);
  const earlier = [{ id: EARLIER_BUCKET, label: '更早' }];
  const future = [{ id: FUTURE_BUCKET, label: '未来日期（异常）' }];
  function timeValue(d: 'month' | 'quarter', at: string | null): DimensionValue[] {
    const t = at ? Date.parse(at) : NaN;
    if (!Number.isFinite(t)) return [];
    const date = new Date(t);
    const span = d === 'month' ? 1 : 3;
    const period = (i: number) => Math.floor(i / span);
    const diff = period(monthIndex(now)) - period(monthIndex(date));
    if (months > 0 && diff < 0) return future;
    if (months > 0 && diff >= Math.ceil(months / span)) return earlier;
    return plain(
      d === 'month'
        ? date.toISOString().slice(0, 7)
        : date.getUTCFullYear() + '-Q' + (1 + Math.floor(date.getUTCMonth() / 3)),
    );
  }
  function values(d: PivotDimension, l: KnowledgeLine, n: KnowledgeNode): DimensionValue[] {
    switch (d) {
      case 'domain':
        return p.domains
          .filter((d) => d.subjectIds.some((id) => l.subjectIds.includes(id)))
          .map((d) => ({ id: d.id, label: d.name }));
      case 'subject':
        return named(l.subjectIds);
      case 'topic':
        return named(l.topicId ? [l.topicId] : []);
      case 'storyline':
        return [{ id: l.key, label: l.label }];
      case 'nodeType':
        return plain(n.kind);
      case 'signalTier':
        return plain(n.signalTier === 'medium' ? 'mid' : n.signalTier);
      case 'signalType':
        return n.signalType ? [{ id: n.signalType, label: SIGNAL_TYPE_LABEL[n.signalType] ?? n.signalType }] : [];
      case 'lineStatus':
        return [{ id: l.status, label: LINE_STATUS_LABEL[l.status] ?? l.status }];
      case 'month':
      case 'quarter':
        return timeValue(d, n.at);
      case 'people':
      case 'projects':
      case 'knowledge':
        return l.groupIds.flatMap((id) => {
          const g = groups.get(id);
          return g?.axis === d ? [{ id, label: g.name }] : [];
        });
      case 'program':
      case 'city': {
        const prefix = d === 'city' ? '城市 · ' : '项目 · ';
        return n.facets.filter((f) => f.startsWith(prefix)).flatMap((f) => plain(f.slice(prefix.length)));
      }
      case 'party':
        return n.parties.flatMap(plain);
      case 'groupTag':
        return plain(n.groupId);
      case 'confidential':
        return plain(n.confidentiality);
      case 'pinned':
        return plain(n.pinned ? 'pinned' : 'ordinary');
    }
  }
  type Total = DimensionValue & { total: number; nodes: Set<string> };
  type Cell = { row: string; col: string; count: number; nodes: Set<string> };
  const rows = new Map<string, Total>(),
    cols = new Map<string, Total>();
  const cells = new Map<string, Cell>();
  function add(totals: Map<string, Total>, v: DimensionValue, key: string) {
    const t = totals.get(v.id) ?? { ...v, total: 0, nodes: new Set<string>() };
    t.total++;
    t.nodes.add(key);
    totals.set(v.id, t);
  }
  // 每个维度在当前证据池里有几个取值、覆盖多少配对：页面据此把空维度置灰。
  const coverageValues = new Map<PivotDimension, Set<string>>(pivotDimensions.map((d) => [d, new Set<string>()]));
  const coveragePairs = new Map<PivotDimension, number>(pivotDimensions.map((d) => [d, 0]));
  const evidence = new Map<string, KnowledgeNode>();
  let pairCount = 0,
    countedPairs = 0,
    grandTotal = 0;
  for (const line of p.lines) {
    for (const member of line.members) {
      pairCount++;
      const key = sourceKey(member),
        node = p.nodeByKey.get(key)!;
      for (const d of pivotDimensions) {
        const vs = values(d, line, node);
        if (!vs.length) continue;
        coveragePairs.set(d, coveragePairs.get(d)! + 1);
        const seen = coverageValues.get(d)!;
        for (const v of vs) seen.add(v.id);
      }
      const r = values(row, line, node),
        c = values(col, line, node);
      if (!r.length || !c.length) continue;
      countedPairs++;
      evidence.set(key, node);
      for (const rv of r)
        for (const cv of c) {
          const cellKey = JSON.stringify([rv.id, cv.id]);
          const cell = cells.get(cellKey) ?? { row: rv.id, col: cv.id, count: 0, nodes: new Set<string>() };
          cell.count++;
          cell.nodes.add(key);
          cells.set(cellKey, cell);
          add(rows, rv, key);
          add(cols, cv, key);
          grandTotal++;
        }
    }
  }
  const rank = (id: string) => (id === EARLIER_BUCKET ? -1 : id === FUTURE_BUCKET ? 1 : 0);
  const order = (a: DimensionValue, b: DimensionValue) =>
    rank(a.id) - rank(b.id) || a.label.localeCompare(b.label, 'zh') || a.id.localeCompare(b.id);
  const axis = (m: Map<string, Total>) =>
    [...m.values()].sort(order).map(({ nodes, ...v }) => ({ ...v, nodes: nodes.size }));
  const sample = (keys: Set<string>): Sample[] =>
    [...keys]
      .map((k) => evidence.get(k)!)
      .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '') || a.id.localeCompare(b.id))
      .slice(0, PIVOT_SAMPLE_LIMIT)
      .map((n) => ({ id: n.id, kind: n.kind, title: (n.title ?? '').slice(0, 120), at: n.at }));
  return {
    data: {
      row,
      col,
      dimensions: pivotDimensions,
      rows: axis(rows),
      cols: axis(cols),
      cells: [...cells.values()]
        .sort((a, b) => a.row.localeCompare(b.row) || a.col.localeCompare(b.col))
        .map(({ nodes, ...c }) => ({ ...c, nodes: nodes.size, samples: sample(nodes) })),
      pairCount,
      countedPairs,
      grandTotal,
      nodeCount: evidence.size,
      unroutedNodes: p.nodes.filter((n) => !n.lineKeys.length).length,
      months,
      coverage: Object.fromEntries(
        pivotDimensions.map((d) => [d, { values: coverageValues.get(d)!.size, pairs: coveragePairs.get(d)! }]),
      ) as Record<PivotDimension, { values: number; pairs: number }>,
    },
    meta: p.meta(evidence.values()),
  };
}
