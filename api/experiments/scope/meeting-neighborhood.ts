import type { freezeStack } from '../../scripts/knowledge/meeting-stack.js';
export type Neighbor = { id: string; speech: number; semantic: number; stage: number; groups: string[] };
const keys = ['speech', 'semantic', 'stage'] as const;
function winner(values: Map<string, number>) {
  const [first, second] = [...values].sort((a, b) => b[1] - a[1]);
  return first && first[1] - (second?.[1] ?? 0) > 1e-9 ? first[0] : undefined;
}
const count = (rows: Neighbor[]) => {
  const counts = new Map<string, number>();
  for (const { id } of rows) counts.set(id, (counts.get(id) ?? 0) + 1);
  return counts;
};

// Compare frequencies across independent meetings before taking a maximum
// per project. Relations define comparison sets and never vote for a label.
function local(rows: Neighbor[]) {
  const all = count(rows);
  const common = winner(all);
  const empty = { common, near: undefined, distinct: undefined };
  if (all.size < 2 || rows.length < 6) return empty;
  const rank = rows.map((row) => ({ row, score: 0, views: 0 }));
  for (const key of keys) {
    rank.sort((a, b) => b.row[key] - a.row[key]);
    if (rank[0].row[key] - rank[rank.length - 1].row[key] < 1e-9) continue;
    for (let i = 0; i < rank.length; ) {
      let end = i + 1;
      while (end < rank.length && rank[i].row[key] - rank[end].row[key] <= 1e-9) end++;
      // Use reciprocal midranks so tied positive scores share the same mass.
      if (rank[i].row[key] > 1e-9)
        for (let j = i; j < end; j++) {
          rank[j].score += 2 / (i + 1 + end);
          rank[j].views++;
        }
      i = end;
    }
  }
  const ordered = rank.filter((t) => t.views >= 2).sort((a, b) => b.score - a.score);
  const limit = Math.min(7, Math.floor(rows.length / 2));
  const cutoff = ordered[limit]?.score ?? 0;
  const top = ordered
    .slice(0, limit)
    .filter((t) => t.score - cutoff > 1e-9)
    .map((t) => t.row);
  const nearby = count(top),
    scores = new Map<string, number>();
  for (const [key, n] of nearby) {
    if (n < 2) continue;
    const p = all.get(key)! / rows.length;
    // Finite population variance is used for ranking, not a significance test.
    const variance = (top.length * p * (1 - p) * (rows.length - top.length)) / (rows.length - 1);
    const lift = (n - top.length * p) / Math.sqrt(variance);
    if (lift >= 1) scores.set(key, lift);
  }
  return { common, near: winner(nearby), distinct: winner(scores) };
}
export function reviewNeighbors(rows: Neighbor[]) {
  const groups = new Map<string, Neighbor[]>();
  for (const row of rows)
    for (const key of new Set(row.groups)) {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(row);
    }
  const choices = new Set<string>();
  for (const group of groups.values()) {
    const match = local(group).distinct;
    if (match) choices.add(match);
  }
  const matched = choices.size === 1 ? [...choices][0] : undefined;
  return { ...local(rows), matched };
}
type Kind = 'project' | 'client';
type Pick = { id: string; kind: Kind; novel: false };
type Picks = Map<string, Pick[]>;
type Grader = ReturnType<typeof freezeStack>['score'];
export function neighborhoodAudit(deny: ReadonlySet<string>) {
  const common: Picks = new Map(),
    near: Picks = new Map(),
    distinct: Picks = new Map(),
    matched: Picks = new Map();
  function predict(meeting: string, kind: Kind, rows: Neighbor[]) {
    const result = reviewNeighbors(rows);
    function store(map: Picks, id?: string) {
      if (id && !deny.has(meeting + ':' + id))
        map.set(meeting, [...(map.get(meeting) ?? []), { id, kind, novel: false }]);
    }
    store(common, result.common);
    store(near, result.near);
    store(distinct, result.distinct);
    store(matched, result.matched);
  }
  function report(grade: Grader, guarded: ReturnType<typeof freezeStack>['guarded'], expanded: Picks) {
    const baseline = new Map([...expanded].filter(([m]) => !guarded.has(m)));
    function select(input: Picks, fn: (m: string, p: Pick) => boolean) {
      const out: Picks = new Map();
      for (const [m, choices] of input) {
        const chosen = choices.filter((p) => fn(m, p));
        if (chosen.length) out.set(m, chosen);
      }
      return out;
    }
    const same = (map: Picks, m: string, p: Pick) => map.get(m)?.find((c) => c.kind === p.kind)?.id;
    const opposes = (m: string, p: Pick) => {
      const answer = same(distinct, m, p),
        team = same(matched, m, p);
      return !!answer && answer !== p.id && (!team || team === answer);
    };
    const retained = select(baseline, (m, p) => !opposes(m, p));
    const removed = select(baseline, opposes);
    const backed = select(baseline, (m, p) => same(distinct, m, p) === p.id);
    const strong = select(distinct, (m, p) => !guarded.has(m) && same(matched, m, p) === p.id);
    const aligned = select(baseline, (m, p) => same(matched, m, p) === p.id && same(distinct, m, p) === p.id);
    const strict = new Map([...strong, ...backed]);
    const repaired = new Map(retained);
    for (const [m, choices] of strong) {
      if (!repaired.has(m)) repaired.set(m, choices);
    }
    const combined = new Map([...guarded, ...repaired]);
    return {
      common: grade(common),
      near: grade(near),
      distinct: grade(distinct),
      matched: grade(matched),
      baseline: grade(baseline),
      removed: grade(removed),
      retained: grade(retained),
      backed: grade(backed),
      strong: grade(strong),
      aligned: grade(aligned),
      strict: grade(new Map([...guarded, ...strict])),
      combined: grade(combined),
    };
  }
  return { predict, report };
}
