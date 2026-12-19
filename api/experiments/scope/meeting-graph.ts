import { createHash } from 'node:crypto';
import { freezeStack, type Layer } from '../../scripts/knowledge/meeting-stack.js';

type Input = Parameters<typeof freezeStack>[0];
type Grader = ReturnType<typeof freezeStack>;
type Reach = Map<string, Map<string, number>>;
type Labels = Map<string, string[]>;
type Picks = Grader['guarded'];
const digest = (id: string, salt: number) =>
  createHash('sha256')
    .update(salt + '|' + id)
    .digest('hex');

// Greedy facility location on the still unassigned meetings. No reference
// availability is used to choose a source, including unsuccessful requests.
export function representatives(reach: Reach, targets: Set<string>, budget: number) {
  const covered = new Map<string, number>();
  const chosen: string[] = [];
  while (chosen.length < budget) {
    let best = '',
      gain = 0;
    for (const [source, influence] of reach) {
      if (chosen.includes(source)) continue;
      let value = 0;
      for (const [target, x] of influence)
        if (targets.has(target)) value += Math.max(0, x - (covered.get(target) ?? 0));
      if (value > gain + 1e-10) {
        gain = value;
        best = source;
      }
    }
    if (!best) break;
    chosen.push(best);
    for (const [target, x] of reach.get(best)!) covered.set(target, Math.max(x, covered.get(target) ?? 0));
  }
  return chosen;
}

export function graphReport(
  input: Input,
  layers: Layer[],
  first: boolean,
  similarity: (target: string, source: string) => number,
  budgets = [5, 10, 20],
) {
  const frozen = freezeStack(input, layers, first);
  const { docs, refs, active, admitted, guarded, score } = frozen;
  const family = (id: string) => docs.get(id)?.family ?? id;
  const ordered = [...docs.values()]
    .filter((d) => d.when)
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  const representativesByFamily = new Map<string, string>();
  for (const d of ordered)
    if (!representativesByFamily.has(family(d.id))) representativesByFamily.set(family(d.id), d.id);
  const sources = [...representativesByFamily.values()];
  const edges: Reach = new Map(sources.map((id) => [id, new Map()]));
  for (const d of ordered) {
    const top = sources
      .filter((id) => family(id) !== family(d.id) && (!first || docs.get(id)!.when < d.when))
      .map((id) => ({ id, value: similarity(d.id, id) }))
      .filter((t) => Number.isFinite(t.value) && t.value > 0)
      .sort((a, b) => b.value - a.value);
    const choices = top.slice(0, 5).filter((t) => t.value - (top[5]?.value ?? 0) > 1e-9);
    const sum = choices.reduce((s, t) => s + t.value, 0);
    for (const t of choices) edges.get(t.id)!.set(d.id, t.value / sum);
  }
  const denied = (m: string, id: string) => input.deny.has(m + ':' + id);
  // Only the strongest path from a source counts. A blocked or duplicate
  // endpoint can never relay a label, even through a cycle in backfill.
  function spread(origin: string, scope?: string) {
    const reached = new Map<string, number>();
    let frontier = new Map([[origin, 1]]);
    for (let hop = 0; hop < 4; hop++) {
      const next = new Map<string, number>();
      for (const [from, mass] of frontier) {
        if (scope && denied(from, scope)) continue;
        for (const [to, w] of edges.get(from) ?? []) {
          if (family(to) === family(origin)) continue;
          const value = mass * w * (hop ? 0.65 : 1);
          if (value <= (reached.get(to) ?? 0)) continue;
          reached.set(to, value);
          if (edges.has(to)) next.set(to, value);
        }
      }
      frontier = next;
    }
    return reached;
  }
  const reach: Reach = new Map(sources.map((id) => [id, spread(id)]));
  const allowed = new Map<string, Map<string, number>>();
  function influence(source: string, scope: string) {
    const key = JSON.stringify([source, scope]);
    if (!allowed.has(key)) allowed.set(key, spread(source, scope));
    return allowed.get(key)!;
  }
  function unique(ids: string[]) {
    const choices = [...new Set(ids)];
    return (['project', 'client'] as const).flatMap((kind) => {
      const matches = choices.filter((id) => active.get(id)?.kind === kind);
      return matches.length === 1 ? matches : [];
    });
  }
  const seeds: Labels = new Map();
  for (const source of sources) {
    const ids = unique(
      admitted.flatMap((layer, i) =>
        ['base', 'execution', 'named'].includes(layers[i].name)
          ? (layer.get(source) ?? []).filter((p) => !p.novel).map((p) => p.id)
          : [],
      ),
    );
    if (ids.length) seeds.set(source, ids);
  }
  function solve(labels: Labels, direct = false) {
    const tally = new Map<string, Map<string, { mass: number; count: number }>>();
    for (const [source, ids] of labels)
      for (const id of ids) {
        for (const [target, value] of direct ? edges.get(source)! : influence(source, id)) {
          if (guarded.has(target)) continue;
          const choices = tally.get(target) ?? new Map<string, { mass: number; count: number }>();
          const prev = choices.get(id) ?? { mass: 0, count: 0 };
          choices.set(id, { mass: prev.mass + value / ids.length, count: prev.count + 1 });
          tally.set(target, choices);
        }
      }
    const loose: Picks = new Map(),
      strict: Picks = new Map();
    for (const [target, choices] of tally) {
      const [leader, next] = [...choices].sort((a, b) => b[1].mass - a[1].mass);
      const [id, { mass, count }] = leader;
      const other = next?.[1].mass ?? 0;
      if (mass - other <= 1e-9 || denied(target, id)) continue;
      const pick = { id, kind: active.get(id)!.kind, novel: false };
      loose.set(target, [pick]);
      if (count >= 2 && mass >= 2 * other) strict.set(target, [pick]);
    }
    return { loose, strict };
  }
  const direct = solve(seeds, true);
  const auto = solve(seeds);
  const blank = new Set(sources.filter((id) => !guarded.has(id)));
  const filter = (p: Picks, ids: Set<string>) => new Map([...p].filter(([id]) => ids.has(id)));
  const gain = score(new Map([...auto.loose].filter(([id]) => !direct.loose.has(id))));
  // Discrete analogue of residual propagation. Freeze both forecasts before
  // reading feedback. Corrections cannot train new corrections.
  function corrections() {
    const forecasts = new Map([...guarded, ...auto.loose]);
    const current = new Map(auto.loose),
      changed: Picks = new Map(),
      previous: Picks = new Map(),
      robust: Picks = new Map(),
      priorRobust: Picks = new Map();
    const recorded = new Map(sources.map((id) => [id, refs.filter((r) => r.meetingId === id)]));
    for (const [target, picks] of auto.loose) {
      const old = picks[0];
      const votes = new Map<string, { mass: number; count: number }>();
      for (const source of sources) {
        if (family(source) === family(target) || !reach.get(source)!.has(target)) continue;
        const prediction = forecasts.get(source)?.filter((t) => t.kind === old.kind);
        if (prediction?.length !== 1 || prediction[0].id !== old.id) continue;
        const ids = unique(
          recorded
            .get(source)!
            .filter(
              (t) => t.kind === old.kind && (!first || (t.boundAt && t.boundAt < docs.get(target)!.when)),
            )
            .map((t) => t.scopeId),
        );
        if (ids.length !== 1) continue;
        const id = ids[0],
          created = active.get(id)?.createdAt;
        if (first && (!created || created >= docs.get(target)!.when)) continue;
        const weight = influence(source, id).get(target);
        if (!weight) continue;
        const prior = votes.get(id) ?? { mass: 0, count: 0 };
        votes.set(id, { mass: prior.mass + weight, count: prior.count + 1 });
      }
      const [best, runner] = [...votes].sort((a, b) => b[1].mass - a[1].mass);
      if (
        !best ||
        best[0] === old.id ||
        denied(target, best[0]) ||
        best[1].mass - (runner?.[1].mass ?? 0) <= 1e-9
      )
        continue;
      const updated = [{ ...old, id: best[0] }];
      current.set(target, updated);
      changed.set(target, updated);
      previous.set(target, picks);
      if (best[1].count >= 2 && best[1].mass >= 2 * (runner?.[1].mass ?? 0)) {
        robust.set(target, updated);
        priorRobust.set(target, picks);
      }
    }
    return {
      previous: score(previous),
      changed: score(changed),
      robust: score(robust),
      priorRobust: score(priorRobust),
      combined: score(new Map([...guarded, ...current])),
    };
  }
  const controls: {
    budget: number;
    size: number;
    guided: ReturnType<typeof paired>;
    random: ReturnType<typeof paired>[];
  }[] = [];
  function paired(requested: string[], evaluation: Set<string>) {
    const assisted = new Map(seeds);
    let answered = 0;
    const withheld = new Set(requested.map(family));
    for (const id of requested) {
      const reply = unique(refs.filter((r) => r.meetingId === id).map((r) => r.scopeId));
      if (reply.length) {
        assisted.set(id, reply);
        answered++;
      }
    }
    const ids = new Set([...evaluation].filter((m) => !withheld.has(family(m))));
    const before = filter(auto.loose, ids);
    const rerun = solve(assisted);
    const after = filter(rerun.loose, ids);
    const changed: Picks = new Map(),
      was: Picks = new Map();
    for (const [id, picks] of after) if (before.get(id)?.[0].id !== picks[0].id) changed.set(id, picks);
    for (const [id, picks] of before) if (after.get(id)?.[0].id !== picks[0].id) was.set(id, picks);
    return {
      asked: requested.length,
      answered,
      excluded: evaluation.size - ids.size,
      before: score(before),
      after: score(after),
      changed: score(changed),
      was: score(was),
      strict: score(filter(rerun.strict, ids)),
    };
  }
  function sample(ids: string[], salt: number) {
    const sorted = ids
      .map((id) => ({ id, key: digest(id, salt) }))
      .sort((a, b) => a.key.localeCompare(b.key));
    return sorted.map((t) => t.id);
  }
  const experiments = [];
  if (!first && budgets.length) {
    const max = Math.max(...budgets);
    const guided = representatives(reach, blank, max);
    // A fixed disjoint evaluation half makes all query policies comparable.
    const split = sample(sources, 0);
    const pool = split.slice(0, Math.floor(split.length / 2));
    const held = new Set(split.slice(pool.length).filter((id) => blank.has(id)));
    const options = new Map(pool.map((id) => [id, reach.get(id)!]));
    const planned = representatives(options, held, max);
    for (const budget of budgets) {
      experiments.push(paired(guided.slice(0, budget), new Set(docs.keys())));
      const selected = planned.slice(0, budget);
      const random = Array.from({ length: 8 }, (_, i) =>
        paired(sample(pool, i + 1).slice(0, selected.length), held),
      );
      controls.push({ budget, size: held.size, guided: paired(selected, held), random });
    }
  }
  return {
    correction: corrections(),
    groups: sources.length,
    seeds: seeds.size,
    baseline: score(guarded),
    direct: score(direct.loose),
    multi: score(auto.loose),
    strict: score(auto.strict),
    gain,
    combined: score(new Map([...guarded, ...auto.loose])),
    strictCombined: score(new Map([...guarded, ...auto.strict])),
    active: experiments,
    controls,
  };
}
