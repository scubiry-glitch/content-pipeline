import { meetingFamilies } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';

type Signal = { scope: string; features: number[] };
type Row = {
  id: string;
  when: string;
  workspace: string;
  family: string;
  print: string;
  signals: Signal[];
  fallback: string[];
};
type Feedback = {
  meetingId: string;
  scopeId: string;
  kind: string;
  boundAt?: string;
  confirmed?: boolean;
  automatic?: boolean;
};
type Decision = { pick: string[]; families: number; pool: string[] };

function dot(a: number[], b: number[]) {
  let total = 0;
  for (let i = 0; i < a.length; i++) total += a[i] * b[i];
  return total;
}

// Fit a regularized pairwise logistic ranker on visible families. Every family
// has the same mass regardless of its number of candidates or renditions.
export function fitPairs(examples: { diff: number[]; mass: number }[]) {
  const weights = Array<number>(examples[0].diff.length).fill(0);
  for (let i = 0; i < 20; i++) {
    const gradient = weights.map((w) => -w);
    let scale = 1;
    for (const { diff, mass } of examples) {
      const slope = mass / (1 + Math.exp(dot(weights, diff)));
      for (let j = 0; j < gradient.length; j++) gradient[j] += diff[j] * slope;
      scale += (mass * dot(diff, diff)) / 4;
    }
    for (let j = 0; j < weights.length; j++) weights[j] += gradient[j] / scale;
  }
  return weights;
}

export function learnOrder(
  ws: string,
  kind: string,
  rows: Row[],
  refs: Feedback[],
  held: ReadonlySet<string>,
  deny: ReadonlySet<string>,
  confirmedOnly = false,
) {
  const docs = rows.filter((d) => ws && d.workspace === ws);
  const groups = meetingFamilies(
    docs.map((d) => ({ id: d.id, text: d.print })),
    new Map(docs.filter((d) => d.family).map((d) => [d.id, d.family])),
  );
  const group = (id: string) => groups.get(id) ?? id;
  const masked = new Set(docs.filter((d) => held.has(d.id)).map((d) => group(d.id)));
  const valid = refs.filter(
    (r) =>
      r.kind === kind &&
      r.boundAt &&
      !r.automatic &&
      (!confirmedOnly || r.confirmed) &&
      !masked.has(group(r.meetingId)) &&
      !deny.has(r.meetingId + ':' + r.scopeId),
  );
  const sources = docs
    .filter((d) => d.when && d.print)
    .map((d) => ({ d, refs: valid.filter((r) => r.meetingId === d.id) }))
    .filter((t) => t.refs.length);
  const results = new Map<string, Decision>();
  for (const query of docs) {
    const training = new Map<string, { d: Row; labels: string[] }[]>();
    for (const row of sources) {
      const key = group(row.d.id);
      if (key === group(query.id) || row.d.when >= query.when) continue;
      const labels = [
        ...new Set(row.refs.filter((t) => t.boundAt! < query.when).map((t) => t.scopeId)),
      ].sort();
      if (!labels.length) continue;
      if (!training.has(key)) training.set(key, []);
      training.get(key)!.push({ d: row.d, labels });
    }
    const examples: { diff: number[]; mass: number }[] = [];
    let families = 0;
    for (const versions of training.values()) {
      const [{ d, labels }] = versions.sort(
        (a, b) => a.d.when.localeCompare(b.d.when) || a.d.id.localeCompare(b.d.id),
      );
      if (versions.some((row) => JSON.stringify(row.labels) !== JSON.stringify(labels))) continue;
      const options = d.signals.filter((s) => !deny.has(d.id + ':' + s.scope));
      const selected = options.filter((t) => labels.includes(t.scope)),
        others = options.filter((t) => !labels.includes(t.scope));
      if (!selected.length || !others.length) continue;
      families++;
      for (const a of selected)
        for (const b of others)
          examples.push({
            diff: a.features.map((v, i) => v - b.features[i]),
            mass: 1 / (selected.length * others.length),
          });
    }
    const allowed = (id: string) => !deny.has(query.id + ':' + id);
    const fallback = query.fallback.filter(allowed);
    if (!families) {
      results.set(query.id, { pick: fallback, pool: fallback, families });
      continue;
    }
    const weights = fitPairs(examples);
    const scored = query.signals
      .filter((t) => allowed(t.scope))
      .map((t) => ({ id: t.scope, value: dot(t.features, weights) }))
      .sort((a, b) => b.value - a.value);
    const pick = scored[0]?.value === scored[1]?.value ? [] : [scored[0].id];
    const pool = scored
      .slice(0, 3)
      .filter((t) => t.value !== scored[3]?.value)
      .map((t) => t.id);
    results.set(query.id, { pick, pool, families });
  }
  return results;
}
