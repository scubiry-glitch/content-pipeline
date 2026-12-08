import { sourceKey } from '../storylines/aggregation.js';
import type { DimensionValue, KnowledgeProjection, KnowledgeLine, KnowledgeNode } from './projection.js';

export const pivotDimensions = [
  'domain',
  'subject',
  'topic',
  'storyline',
  'nodeType',
  'signalTier',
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

export function knowledgePivot(p: KnowledgeProjection, row: PivotDimension, col: PivotDimension) {
  const groups = new Map(p.groups.map((g) => [g.id, g]));
  const labels = new Map([
    ...p.subjects.map((s) => [s.id, s.name] as const),
    ...p.topics.map((t) => [t.id, t.label] as const),
  ]);
  const named = (ids: string[]): DimensionValue[] =>
    [...new Set(ids)].map((id) => ({ id, label: labels.get(id) ?? id }));
  const plain = (s: string | null | undefined) => (s ? [{ id: s, label: s }] : []);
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
      case 'month':
      case 'quarter': {
        const t = n.at ? Date.parse(n.at) : NaN;
        if (!Number.isFinite(t)) return [];
        const date = new Date(t);
        return plain(
          d === 'month'
            ? date.toISOString().slice(0, 7)
            : date.getUTCFullYear() + '-Q' + (1 + Math.floor(date.getUTCMonth() / 3)),
        );
      }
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
  type Total = DimensionValue & { total: number };
  const rows = new Map<string, Total>(),
    cols = new Map<string, Total>();
  const cells = new Map<string, { row: string; col: string; count: number }>();
  function add(totals: Map<string, Total>, v: DimensionValue) {
    const t = totals.get(v.id) ?? { ...v, total: 0 };
    t.total++;
    totals.set(v.id, t);
  }
  const evidence = new Map<string, KnowledgeNode>();
  let pairCount = 0,
    countedPairs = 0,
    grandTotal = 0;
  for (const line of p.lines) {
    for (const member of line.members) {
      pairCount++;
      const key = sourceKey(member),
        node = p.nodeByKey.get(key)!;
      const r = values(row, line, node),
        c = values(col, line, node);
      if (!r.length || !c.length) continue;
      countedPairs++;
      evidence.set(key, node);
      for (const rv of r)
        for (const cv of c) {
          const key = JSON.stringify([rv.id, cv.id]);
          const cell = cells.get(key) ?? { row: rv.id, col: cv.id, count: 0 };
          cell.count++;
          cells.set(key, cell);
          add(rows, rv);
          add(cols, cv);
          grandTotal++;
        }
    }
  }
  const order = (a: DimensionValue, b: DimensionValue) =>
    a.label.localeCompare(b.label, 'zh') || a.id.localeCompare(b.id);
  return {
    data: {
      row,
      col,
      dimensions: pivotDimensions,
      rows: [...rows.values()].sort(order),
      cols: [...cols.values()].sort(order),
      cells: [...cells.values()].sort((a, b) => a.row.localeCompare(b.row) || a.col.localeCompare(b.col)),
      pairCount,
      countedPairs,
      grandTotal,
    },
    meta: p.meta(evidence.values()),
  };
}
