import { contrastReplay } from './meeting-contrast.js';
import {
  projectForest,
  type WorkGroup,
  type JointChoice,
} from '../../src/modules/meeting-notes/scope/projectForest.js';

type Input = Parameters<typeof projectForest>;
type Ref = { meetingId: string; scopeId: string; kind: string };
type Choice = { meeting: string; scope: string };
type Added = Choice & { kind: string };

function labels(refs: Ref[], deny: ReadonlySet<string>) {
  const result = new Map<string, Set<string>>();
  for (const r of refs) {
    if (r.kind !== 'project' || deny.has(r.meetingId + ':' + r.scopeId)) continue;
    const group = result.get(r.meetingId) ?? new Set<string>();
    group.add(r.scopeId);
    result.set(r.meetingId, group);
  }
  return result;
}

// Clustering has already finished without any directory links. References
// enter here only for measuring whether each group recovers a single project.
export function blindReport(groups: WorkGroup[], sample: string[], refs: Ref[], deny: ReadonlySet<string>) {
  const reference = labels(refs, deny);
  const selected = new Set(sample);
  const subset = groups.filter((g) => g.nodes.some((n) => selected.has(n.meeting)));
  const metrics = (raw: WorkGroup[]) => {
    const unique = new Map<string, WorkGroup>();
    for (const g of raw) {
      const id = JSON.stringify(g.nodes.map((n) => n.family).sort());
      if (!unique.has(id)) unique.set(id, g);
    }
    const projects = new Set<string>(),
      participants = new Set<string>(),
      recovered = new Set<string>();
    let consistent = 0,
      mixed = 0,
      partial = 0,
      unknown = 0,
      ambiguous = 0;
    for (const g of unique.values()) {
      const records = g.nodes.map((n) => reference.get(n.meeting));
      const known = new Set(records.flatMap((r) => (r ? [...r] : [])));
      for (const n of g.nodes) if (selected.has(n.meeting)) participants.add(n.family);
      if (records.some((s) => s && s.size > 1)) ambiguous++;
      else if (known.size > 1) mixed++;
      else if (!known.size) unknown++;
      else if (records.some((x) => !x)) partial++;
      else {
        consistent++;
        projects.add([...known][0]);
        for (const n of g.nodes) if (selected.has(n.meeting)) recovered.add(n.family);
      }
    }
    return {
      groups: unique.size,
      consistent,
      mixed,
      partial,
      unknown,
      ambiguous,
      projects: projects.size,
      families: participants.size,
      recovered: recovered.size,
    };
  };
  const triples = subset.filter((s) => s.nodes.length >= 3);
  return {
    all: metrics(subset),
    pairs: metrics(subset.filter((s) => s.nodes.length === 2)),
    triples: metrics(triples),
    corroborated: metrics(
      triples.filter((g) => g.edges.every((e) => Number(e.owner) + Number(e.object) + Number(e.goal) >= 2)),
    ),
  };
}

export function forestReplay<T extends { covered: number }>(
  ws: string,
  index: Input[1],
  catalog: Input[2],
  deny: Input[3],
  seeds: Input[4],
  refs: Ref[],
  score: (first: boolean, ids: string[], extra: Choice[]) => T,
  reviews?: { meeting: string; scope: string; accepted: boolean }[],
) {
  const forest = projectForest(ws, index, catalog, deny, seeds);
  const actual = labels(refs, deny);
  const contrast = reviews
    ? contrastReplay(ws, index, catalog, deny, actual, reviews, forest.groups, score)
    : undefined;
  const eligible = new Map<string, JointChoice>();
  return (sample: string[], first: boolean, open: ReadonlySet<string>, existing: Added[]) => {
    const skip = new Set(existing.map((t) => t.meeting));
    const predictions = [...open]
      .filter((id) => !skip.has(id))
      .map((id) => {
        const key = first + ':' + id;
        if (!eligible.has(key)) eligible.set(key, forest.predict(id, first));
        return eligible.get(key)!;
      });
    const measure = (field: 'weak' | 'grounded' | 'repeated' | 'accepted') => {
      const totals = { hit: 0, conflict: 0, unknown: 0, ambiguous: 0, unnamedHit: 0, unnamedConflict: 0 };
      for (const x of predictions) {
        const scope = x[field];
        if (!scope) continue;
        const s = actual.get(x.meeting);
        if (!s) {
          totals.unknown++;
          continue;
        }
        if (s.size !== 1) {
          totals.ambiguous++;
          continue;
        }
        const hit = s.has(scope);
        totals[hit ? 'hit' : 'conflict']++;
        if (!x.named.includes([...s][0])) totals[hit ? 'unnamedHit' : 'unnamedConflict']++;
      }
      return totals;
    };
    const prior = existing.filter((x) => x.kind === 'project');
    const added = predictions.flatMap((x) => (x.accepted ? [{ meeting: x.meeting, scope: x.accepted }] : []));
    const total = score(first, sample, []);
    const afterProjects = score(first, sample, [...prior, ...added]);
    const touched = predictions.filter((p) => p.groups);
    const result = {
      ...(contrast ? { contrast: contrast(sample, first, predictions, existing) } : {}),
      base: total.covered + skip.size,
      covered: total.covered + skip.size + added.length,
      afterProjects,
      open: predictions.length,
      connected: touched.length,
      indirect: touched.filter((p) => p.paths.some((x) => x.steps === 2)).length,
      contested: touched.filter((p) => p.conflict).length,
      anonymous: touched.filter((p) => !p.paths.some((x) => !!x.scope)).length,
      weak: measure('weak'),
      grounded: measure('grounded'),
      repeated: measure('repeated'),
      accepted: measure('accepted'),
    };
    if (first) return result;
    const masked = blindReport(forest.groups, sample, refs, deny);
    const unidentified = forest.groups.filter((g) =>
      g.nodes.every(
        (n) =>
          !seeds.some((s) => s.meeting === n.meeting && s.key === n.key) &&
          !index.cards.rows.find((t) => t.id === n.meeting)?.anchor,
      ),
    );
    const unresolved = blindReport(unidentified, sample, refs, deny);
    const candidates = new Set(
      catalog.filter((p) => p.kind === 'project' && p.status === 'active').map((s) => s.id),
    );
    const support = new Map<string, Set<string>>();
    for (const row of index.cards.rows) {
      const labels = actual.get(row.id);
      if (labels?.size !== 1) continue;
      const id = [...labels][0];
      if (!candidates.has(id)) continue;
      const ids = support.get(id) ?? new Set<string>();
      ids.add(row.family);
      support.set(id, ids);
    }
    return {
      ...result,
      possible: [...support.values()].filter((x) => x.size >= 3).length,
      edges: forest.edges,
      masked,
      unresolved,
    };
  };
}
