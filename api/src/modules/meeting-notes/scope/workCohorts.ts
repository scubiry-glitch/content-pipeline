// An unlabeled cohort is evidence to review. It never represents a registered Scope.
export type Evidence = {
  workspace: string;
  id: string;
  family: string;
  when: string;
  triggered: boolean;
  views: [number[], number[]];
  goal: number[];
  action: number[];
};
type Mode = 'nearest' | 'split' | 'goal' | 'action' | 'pair' | 'mean';
type Row = { meeting: string; peers: string[] };
export function unitMean(vectors: number[][]) {
  if (!vectors.length || !vectors[0].length) return [];
  if (vectors.some((v) => v.length !== vectors[0].length || !v.every(Number.isFinite)))
    throw Error('invalid work vector');
  const sum = vectors[0].map((_, j) => vectors.reduce((s, v) => s + v[j], 0));
  const length = Math.hypot(...sum);
  return length ? sum.map((x) => x / length) : [];
}
function dot(a: number[], b: number[]) {
  if (!a.length || !b.length) return -Infinity;
  if (a.length !== b.length) throw Error('inconsistent work dimensions');
  let r = 0;
  for (let j = 0; j < a.length; j++) r += a[j] * b[j];
  return r;
}
// Maximize sensitivity minus false-positive rate using past meetings only.
// On equal separation prefer the higher threshold. No separability means no threshold.
export function calibrate(within: number[], between: number[], ordered = false) {
  if (!within.length || !between.length) return;
  const pos = [...within].sort((a, b) => b - a);
  const neg = ordered ? between : [...between].sort((a, b) => b - a);
  let best = 0,
    cut: number | undefined,
    j = 0;
  for (let i = 0; i < pos.length; i++) {
    if (pos[i] === pos[i + 1]) continue;
    while (j < neg.length && neg[j] >= pos[i]) j++;
    const score = (i + 1) * neg.length - j * pos.length;
    if (score > best) {
      best = score;
      cut = (pos[i] + Math.max(pos[i + 1] ?? -Infinity, neg[j])) / 2;
    }
  }
  return cut;
}
type Doc = Evidence & { body: number[] };
const usable = (d: Doc) => d.views.every((v) => v.length) && d.body.length > 0;
const affinity = (a: Doc, b: Doc) => Math.min(...a.views.flatMap((v) => b.views.map((u) => dot(v, u))));

// Grow groups in receipt order. Supporting versions are frozen to one per family.
// At intake, a batch can see older groups only. At backfill the first member
// also receives the independent witnesses that arrived after it.
export function growCohorts(workspace: string, docs: Evidence[], first: boolean, mode: Mode) {
  if (!workspace) throw Error('workspace required');
  const rows = docs
    .filter((d) => d.workspace === workspace && (!first || (d.triggered && d.when)))
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id))
    .map((d) => ({
      ...d,
      views: d.views.map((v) => unitMean([v])) as Evidence['views'],
      body: unitMean(d.views.filter((v) => v.length)),
      goal: unitMean([d.goal]),
      action: unitMean([d.action]),
    }));
  if (new Set(rows.map((d) => d.id)).size !== rows.length || rows.some((d) => !d.family))
    throw Error('ambiguous meeting');
  const groups: Doc[][] = [],
    previous: Doc[] = [],
    seen = new Set<string>();
  const within: number[] = [],
    results: Row[] = [];
  let between: number[] = [];
  function observe(q: Doc) {
    within.push(dot(...q.views));
    const added: number[] = [];
    for (const p of previous) for (const v of p.views) for (const u of q.views) added.push(dot(u, v));
    if (first) {
      added.sort((a, b) => b - a);
      const merged = new Array<number>(between.length + added.length);
      for (let i = 0, j = 0, k = 0; k < merged.length; k++)
        merged[k] =
          j === added.length || (i < between.length && between[i] >= added[j]) ? between[i++] : added[j++];
      between = merged;
    } else between.push(...added);
    previous.push(q);
  }
  const compare = (a: Doc, b: Doc) =>
    mode === 'mean'
      ? a.views.flatMap((v) => b.views.map((u) => dot(v, u))).reduce((s, n) => s + n, 0) / 4
      : affinity(a, b);
  function choose(q: Doc, cut?: number) {
    if (!usable(q) || !groups.length) return;
    const best = (v: number[]) => {
      if (!v.length) return;
      const ordered = groups
        .map((g) => ({ g, s: Math.max(...g.map((p) => dot(v, p.body))) }))
        .sort((a, b) => b.s - a.s);
      if (ordered[0].s <= 0 || (ordered[1] && ordered[0].s - ordered[1].s < 1e-9)) return;
      return ordered[0].g;
    };
    if (cut === undefined) return;
    const group = best(q.views[0]);
    if (!group || best(q.views[1]) !== group) return;
    if (mode === 'goal' && best(q.goal) !== group) return;
    if (mode === 'action' && best(q.action) !== group) return;
    // A new member must agree with every previous member. A bridge cannot
    // silently merge two already established groups.
    if (group.some((p) => compare(p, q) < cut)) return;
    return group;
  }
  const unique = rows.filter((d) => {
    if (seen.has(d.family) || !usable(d)) return false;
    seen.add(d.family);
    return true;
  });
  const admitted = new Set(unique);
  if (mode === 'nearest' || mode === 'pair') {
    return rows.map((q) => {
      const sources = admitted.has(q)
        ? unique.filter((p) => p.family !== q.family && (!first || p.when < q.when))
        : [];
      const best = (v: number[]) => {
        const options = sources.map((p) => ({ p, s: dot(p.body, v) })).sort((a, b) => b.s - a.s);
        const top = options[0];
        return top && top.s > 0 && (!options[1] || top.s - options[1].s >= 1e-9) ? top.p.id : undefined;
      };
      const id = mode === 'nearest' ? best(q.body) : best(q.views[0]);
      return { meeting: q.id, peers: id && (mode === 'nearest' || id === best(q.views[1])) ? [id] : [] };
    });
  }
  if (!first) for (const d of unique) observe(d);
  const finalCut = !first ? calibrate(within, between) : undefined;
  for (let i = 0; i < rows.length; ) {
    let end = i + 1;
    if (first) while (end < rows.length && rows[end].when === rows[i].when) end++;
    const cut = first ? calibrate(within, between, true) : finalCut;
    const batch = rows.slice(i, end).map((q) => ({ q, group: admitted.has(q) ? choose(q, cut) : undefined }));
    for (const { q, group } of batch) {
      const witnesses = (group ?? []).filter((p) => p.family !== q.family);
      results.push({ meeting: q.id, peers: witnesses.map((p) => p.id) });
    }
    for (const { q, group } of batch) {
      if (!admitted.has(q)) continue;
      // Simultaneous, incompatible entrants must not poison later votes.
      const conflict =
        group &&
        cut !== undefined &&
        batch.some((t) => t.group === group && t.q !== q && admitted.has(t.q) && compare(q, t.q) < cut);
      if (!group || conflict) groups.push([q]);
      else group.push(q);
      if (first) observe(q);
    }
    i = end;
  }
  if (!first) {
    const membership = new Map(groups.flatMap((g) => g.map((d) => [d.id, g] as const)));
    for (const r of results) {
      const group = membership.get(r.meeting);
      if (group) r.peers = group.filter((d) => d.id !== r.meeting).map((d) => d.id);
    }
  }
  return results;
}
