import { meetingFamilies } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { freezeStack, type Layer } from '../../scripts/knowledge/meeting-stack.js';

type Input = Omit<Parameters<typeof freezeStack>[0], 'docs'> & {
  docs: Array<Parameters<typeof freezeStack>[0]['docs'][number] & { text: string }>;
};
type Kind = 'project' | 'client';
type Evidence = Record<Kind, ReadonlyMap<string, { scope: string; features: number[] }[]>>;
type Candidate = { kind: Kind; id: string; novel: false; x: number[] };
type Observation = { x: number[]; y: number; mass: number };
const dot = (a: number[], b: number[]) => {
  let n = 0;
  for (let i = 0; i < a.length; i++) n += a[i] * b[i];
  return n;
};

// Regularized logistic score shared across kinds. Neither identity nor label
// frequency is a feature. This is a ranking diagnostic, not calibrated confidence.
export function fitRelevance(rows: Observation[]) {
  const weights = Array<number>(rows[0].x.length).fill(0);
  const scale = 1 + rows.reduce((s, t) => s + (t.mass * dot(t.x, t.x)) / 4, 0);
  for (let step = 0; step < 60; step++) {
    const gradient = weights.map((w) => -w);
    for (const { x, y, mass } of rows) {
      const residual = mass * (y - 1 / (1 + Math.exp(-dot(x, weights))));
      for (let j = 0; j < x.length; j++) gradient[j] += residual * x[j];
    }
    for (let j = 0; j < weights.length; j++) weights[j] += gradient[j] / scale;
  }
  return weights;
}

export function selectorReport(
  input: Input,
  layers: Layer[],
  agreementLayers: number,
  first: boolean,
  signals?: Evidence,
) {
  const { admitted, score, refs, active } = freezeStack(input, layers, first);
  const { guarded } = freezeStack(input, layers.slice(0, agreementLayers), first);
  const docs = input.docs.filter((d) => d.workspace === input.workspace);
  const families = meetingFamilies(
    docs,
    new Map(docs.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const options = new Map<string, Candidate[]>();
  for (const d of docs) {
    const proposals = admitted.map((layer) => (layer.get(d.id) ?? []).filter((c) => !c.novel));
    const choices = new Map(proposals.flat().map((t) => [t.id, t]));
    options.set(
      d.id,
      Array.from(choices.values(), ({ id, kind }) => {
        const f = signals?.[kind].get(d.id)?.find((t) => t.scope === id)?.features ?? [];
        const x = [
          1,
          Number(kind === 'project'),
          Number(input.roots.has(d.id)),
          Number([...choices.values()].some((c) => c.kind === kind && c.id !== id)),
          ...proposals.map((layer) => Number(layer.some((c) => c.id === id))),
          ...[1, 5, 9].map((i) => Number(f[i] > 0)),
          ...[0, 4, 8, 12, 13, 14].map((i) => Math.min(f[i] ?? 0, 2)),
        ];
        return { kind, id, novel: false, x };
      }),
    );
  }
  const labels = new Map(docs.map((d) => [d.id, refs.filter((t) => t.meetingId === d.id)]));

  // Do not use the target's reference, even to choose which kind to predict.
  function replay(operatorOnly: boolean) {
    const top = new Map<string, Candidate[]>(),
      medium = new Map<string, Candidate[]>(),
      strict = new Map<string, Candidate[]>(),
      added = new Map<string, Candidate[]>();
    let trained = 0,
      ties = 0;
    const history = docs
      .filter((d) => d.when && d.text.trim() && options.get(d.id)?.length)
      .map((d) => ({
        d,
        family: families.get(d.id)!,
        labels: labels.get(d.id)!.filter((r) => r.boundAt && (!operatorOnly || r.confirmed)),
      }))
      .filter((h) => h.labels.length)
      .sort((a, b) => a.d.when.localeCompare(b.d.when) || a.d.id.localeCompare(b.d.id));
    const cache = new Map<string, number[] | null>();
    for (const target of docs) {
      const choices = options.get(target.id)!;
      if (!choices.length || (first && !target.when)) continue;
      const seen = new Map<string, { key: string; source: string; sample: Observation[] } | null>();
      for (const { d, family, labels: all } of history) {
        if (family === families.get(target.id) || (first && d.when >= target.when)) continue;
        const visible = all.filter((r) => !first || r.boundAt! < target.when);
        if (!visible.length) continue;
        const key = JSON.stringify([...new Set(visible.map((t) => t.scopeId))].sort());
        // One earlier rendition per family. Conflicting versions abstain.
        if (seen.has(family)) {
          if (seen.get(family)?.key !== key) seen.set(family, null);
          continue;
        }
        const sample: Observation[] = [];
        for (const c of options.get(d.id)!) {
          const same = visible.filter((t) => t.kind === c.kind);
          if (!same.length || (c.kind === 'project' && new Set(same.map((t) => t.scopeId)).size > 1))
            continue;
          sample.push({ x: c.x, y: Number(same.some((t) => t.scopeId === c.id)), mass: 1 });
        }
        for (const t of sample) t.mass = 1 / sample.length;
        seen.set(family, { key, source: d.id, sample });
      }
      const valid = [...seen].filter(([, v]) => v?.sample.length);
      if (valid.length < 10) continue;
      const signature = JSON.stringify(valid.map(([k, v]) => [k, v!.source, v!.key]));
      if (!cache.has(signature)) {
        const rows = valid.flatMap(([, v]) => v!.sample);
        cache.set(signature, rows.some((t) => t.y) && rows.some((t) => !t.y) ? fitRelevance(rows) : null);
      }
      const weights = cache.get(signature);
      if (!weights) continue;
      trained++;
      const [best, runner] = choices
        .map((c) => ({ c, value: dot(c.x, weights) }))
        .sort((a, b) => b.value - a.value);
      if (runner && best.value - runner.value <= 1e-9) {
        ties++;
        continue;
      }
      top.set(target.id, [best.c]);
      if (best.value >= 0) {
        medium.set(target.id, [best.c]);
        if (!guarded.has(target.id)) added.set(target.id, [best.c]);
      }
      if (best.value >= Math.log(4)) strict.set(target.id, [best.c]);
    }
    return {
      trained,
      ties,
      top: score(top),
      medium: score(medium),
      strict: score(strict),
      added: score(added),
      combined: score(new Map([...guarded, ...added])),
    };
  }

  // Reference intersection is an upper bound for existing candidates only.
  // Computed after prediction, never available to the selector.
  function reach(kind?: Kind) {
    const counts = { unreferenced: 0, unavailable: 0, missed: 0, retrieved: 0 };
    for (const d of docs) {
      const expected = labels.get(d.id)!.filter((t) => !kind || kind === t.kind);
      const eligible = expected.filter((t) => {
        const created = active.get(t.scopeId)?.createdAt;
        return !first || (created && d.when && created < d.when);
      });
      if (!expected.length) counts.unreferenced++;
      else if (!eligible.length) counts.unavailable++;
      else if (options.get(d.id)!.some((c) => eligible.some((t) => t.scopeId === c.id))) counts.retrieved++;
      else counts.missed++;
    }
    return counts;
  }
  return {
    operator: replay(true),
    recorded: replay(false),
    ceiling: { any: reach(), project: reach('project'), client: reach('client') },
  };
}
