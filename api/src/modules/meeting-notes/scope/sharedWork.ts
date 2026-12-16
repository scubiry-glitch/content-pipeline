import { evolutionFamilies, type EvolutionInput, type EvolutionPath } from './evolutionGraph.js';

type Link = 'exact' | 'context' | 'control';
type Pair = {
  earlier: string;
  later: string;
  kind: Link;
  opposed: boolean;
  witnesses: { left: string[]; right: string[] }[];
};
const opposite = [
  ['confirms', 'falsifies'],
  ['validates', 'invalidates'],
  ['completes', 'cancels'],
  ['reaffirms', 'supersedes'],
];

// Two responses to the same original item need not refer to each other.
// The two arms must independently survive evolutionGraph at their own cutoffs.
export function sharedWork(input: EvolutionInput, paths: EvolutionPath[], first: boolean) {
  const visible = input.docs.filter((d) => d.workspace === input.workspace);
  const docs = new Map(visible.map((d) => [d.id, d]));
  const families = evolutionFamilies(visible);
  const byOrigin = new Map<string, EvolutionPath[]>();
  const linked = new Set<string>();
  const key = (a: string, b: string) => JSON.stringify([a, b]);
  for (const p of paths) {
    if (p.hops !== 1 || !docs.has(p.meeting) || !docs.has(p.prior)) continue;
    if (p.ids.length === 1) linked.add(key(p.prior, p.meeting));
    if (p.relations.includes('reuses')) continue;
    if (p.via && (!p.end.startsWith('mn.decision:') || p.ids.length !== 2)) continue;
    if (first) {
      const old = docs.get(p.prior)!.when,
        now = docs.get(p.meeting)!.when;
      if (!old || !now || old >= now) continue;
    }
    const list = byOrigin.get(p.prior) ?? [];
    list.push(p);
    byOrigin.set(p.prior, list);
  }
  const pairs = new Map<string, Pair>();
  const rank = { control: 0, context: 1, exact: 2 };
  for (const group of byOrigin.values()) {
    for (let i = 0; i < group.length; i++)
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i],
          b = group[j];
        if (a.meeting === b.meeting || families.get(a.meeting) === families.get(b.meeting)) continue;
        let left = docs.get(a.meeting)!,
          right = docs.get(b.meeting)!;
        if (left.day > right.day || (left.day === right.day && left.id > right.id))
          [left, right] = [right, left];
        const k = key(left.id, right.id);
        if (linked.has(k)) continue;
        if (first) {
          const finished = input.runs.get(left.id);
          if (left.day >= right.day || !finished || finished >= right.when || left.when >= right.when)
            continue;
        }
        const match = a.end === b.end;
        const kind: Link = !match ? 'control' : a.via || b.via ? 'context' : 'exact';
        const pair: Pair = pairs.get(k) ?? {
          earlier: left.id,
          later: right.id,
          kind,
          opposed: false,
          witnesses: [],
        };
        if (rank[kind] < rank[pair.kind]) continue;
        if (rank[kind] > rank[pair.kind]) {
          pair.kind = kind;
          pair.witnesses = [];
        }
        if (
          kind === 'exact' &&
          opposite.some(
            (set) =>
              a.relations[0] !== b.relations[0] &&
              set.includes(a.relations[0]) &&
              set.includes(b.relations[0]),
          )
        )
          pair.opposed = true;
        const [x, y] = a.meeting === left.id ? [a, b] : [b, a];
        pair.witnesses.push({ left: x.ids, right: y.ids });
        pairs.set(k, pair);
      }
  }
  return [...pairs.values()];
}
