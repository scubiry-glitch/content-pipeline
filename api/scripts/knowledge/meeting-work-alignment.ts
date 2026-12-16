// Maximum-weight rectangular assignment via the Hungarian algorithm.
// Zero weight permits leaving a job unmatched. Each task can contribute once.
export function optimalSum(weights: number[][]): number {
  if (!weights.length || !weights[0].length) return 0;
  const n = weights.length,
    m = weights[0].length;
  if (n > m) return optimalSum(weights[0].map((_, j) => weights.map((row) => row[j])));
  const u = new Float64Array(n + 1),
    v = new Float64Array(m + 1);
  const match = new Int32Array(m + 1),
    prev = new Int32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    match[0] = i;
    const dist = new Float64Array(m + 1).fill(Infinity),
      seen = new Uint8Array(m + 1);
    let j = 0;
    do {
      seen[j] = 1;
      const row = match[j];
      let delta = Infinity,
        k = 0;
      for (let t = 1; t <= m; t++)
        if (!seen[t]) {
          const w = weights[row - 1][t - 1];
          if (!Number.isFinite(w)) throw Error('invalid alignment weight');
          const d = -Math.max(0, w) - u[row] - v[t];
          if (d < dist[t]) {
            dist[t] = d;
            prev[t] = j;
          }
          if (dist[t] < delta) {
            delta = dist[t];
            k = t;
          }
        }
      for (let t = 0; t <= m; t++) {
        if (seen[t]) {
          u[match[t]] += delta;
          v[t] -= delta;
        } else dist[t] -= delta;
      }
      j = k;
    } while (match[j]);
    do {
      const parent = prev[j];
      match[j] = match[parent];
      j = parent;
    } while (j);
  }
  return v[0];
}
type Occurrence = { workspace: string; id: string; day: string; when: string; family?: string };
type Case<T> = { d: T; vector: number[] };
function best<T>(candidates: { d: T; value: number }[]) {
  const hi = Math.max(0, ...candidates.map((c) => c.value));
  const winners = candidates.filter((c) => Math.abs(c.value - hi) < 1e-9);
  return hi > 1e-9 && winners.length === 1 ? winners[0].d : undefined;
}
// No links, project names, outcomes, or project IDs. Documents have already
// been deduplicated. Compare raw best match with a one-to-one work alignment.
export function matchWorksets<T extends Occurrence>(workspace: string, actions: Case<T>[], first: boolean) {
  if (!workspace) throw Error('missing workspace');
  const groups = new Map<T, number[][]>();
  for (const { d, vector } of actions) {
    if (d.workspace !== workspace || !d.day || !d.when || !vector.length) continue;
    const group = groups.get(d) ?? [];
    group.push(vector);
    groups.set(d, group);
  }
  const result = new Map<T, { single?: T; joint?: T }>();
  for (const [q, query] of groups) {
    const sums = new Float64Array(query.length);
    let count = 0;
    const histories = [];
    for (const [p, prior] of groups) {
      if (p.day >= q.day || (first && p.when >= q.when) || (q.family ?? q.id) === (p.family ?? p.id))
        continue;
      count += prior.length;
      const matrix = query.map((a, i) =>
        prior.map((b) => {
          if (a.length !== b.length) throw Error('inconsistent embedding dimensions');
          let dot = 0;
          for (let k = 0; k < a.length; k++) dot += a[k] * b[k];
          sums[i] += dot;
          return dot;
        }),
      );
      histories.push({ d: p, matrix });
    }
    if (!count) continue;
    const scores = histories.map(({ d, matrix }) => {
      // Subtract each new action's mean similarity to the available history.
      const weights = matrix.map((row, i) => row.map((s) => s - sums[i] / count));
      return {
        d,
        single: Math.max(...weights.map((row) => Math.max(...row))),
        joint: optimalSum(weights) / Math.sqrt(query.length * matrix[0].length),
      };
    });
    result.set(q, {
      single: best(scores.map((s) => ({ d: s.d, value: s.single }))),
      joint: best(scores.map((s) => ({ d: s.d, value: s.joint }))),
    });
  }
  return result;
}
