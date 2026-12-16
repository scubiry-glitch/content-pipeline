import type { applyProjectCards } from '../../src/modules/meeting-notes/scope/projectCards.js';

type Reference = { meetingId: string; scopeId: string; kind: string };
type Baseline = {
  covered: number;
  project: { hit: number; conflict: number; unverified: number; ambiguous?: number; excluded?: number };
};

// Only aggregate counts leave the replay. A correct additional project on an
// already classified meeting is useful, but it does not increase coverage.
export function projectCardReport(
  predictions: ReturnType<typeof applyProjectCards>,
  refs: Reference[],
  deny: ReadonlySet<string>,
  sample: string[],
  baseline: (ids: string[]) => Baseline,
) {
  const rows = predictions
    .filter((p) => sample.includes(p.meeting))
    .map((p) => {
      const actual = refs.filter(
        (r) => r.meetingId === p.meeting && r.kind === 'project' && !deny.has(r.meetingId + ':' + r.scopeId),
      );
      const id = actual.length === 1 ? actual[0].scopeId : undefined;
      const { covered, project } = baseline([p.meeting]);
      return {
        p,
        id,
        ambiguous: actual.length > 1,
        covered,
        assigned: !!(
          project.hit ||
          project.conflict ||
          project.unverified ||
          project.ambiguous ||
          project.excluded
        ),
        unnamed: !!id && !p.named.includes(id),
      };
    });
  const known = rows.filter((r) => r.id);
  const unnamed = known.filter((r) => r.unnamed);
  const modes = ['described', 'anchor', 'nearest', 'profile', 'consensus', 'distinct', 'supported'] as const;
  const measure = (mode: (typeof modes)[number]) => {
    const totals = {
      hit: 0,
      conflict: 0,
      unknown: 0,
      unnamedHit: 0,
      unnamedConflict: 0,
      added: 0,
      addedHits: 0,
      addedConflict: 0,
      addedUnknown: 0,
      newCoverage: 0,
      newHits: 0,
      newConflict: 0,
      newUnknown: 0,
    };
    for (const { p, id, covered, assigned, unnamed, ambiguous } of rows) {
      const candidate = p[mode];
      if (!candidate || ambiguous || deny.has(p.meeting + ':' + candidate)) continue;
      totals[!id ? 'unknown' : candidate === id ? 'hit' : 'conflict']++;
      if (unnamed) totals[candidate === id ? 'unnamedHit' : 'unnamedConflict']++;
      if (assigned) continue;
      totals.added++;
      totals[!id ? 'addedUnknown' : candidate === id ? 'addedHits' : 'addedConflict']++;
      if (!covered) {
        totals.newCoverage++;
        totals[!id ? 'newUnknown' : candidate === id ? 'newHits' : 'newConflict']++;
      }
    }
    return totals;
  };
  return {
    records: sample.length,
    eligible: rows.length,
    known: known.length,
    unnamed: unnamed.length,
    ambiguous: rows.filter((r) => r.ambiguous).length,
    projects: new Set(known.map((r) => r.id)).size,
    seeded: new Set(rows.flatMap((r) => r.p.anchor ?? [])).size,
    reachable: known.filter((r) => r.p.available.includes(r.id!)).length,
    repeatable: known.filter((r) => r.p.repeated.includes(r.id!)).length,
    unnamedReach: unnamed.filter((r) => r.p.available.includes(r.id!)).length,
    unnamedRepeat: unnamed.filter((r) => r.p.repeated.includes(r.id!)).length,
    modes: Object.fromEntries(modes.map((mode) => [mode, measure(mode)])),
  };
}

export function projectNeighborhood(
  rows: ReturnType<
    typeof import('../../src/modules/meeting-notes/scope/projectCards.js').findProjectNeighbors
  >,
  refs: Reference[],
  deny: ReadonlySet<string>,
  sample: string[],
  parents: ReadonlyMap<string, string> = new Map(),
) {
  const root = (id: string) => {
    const seen = new Set<string>();
    while (parents.has(id)) {
      if (seen.has(id)) return;
      seen.add(id);
      id = parents.get(id)!;
    }
    return id;
  };
  const labels = new Map<string, Set<string>>();
  for (const r of refs) {
    if (r.kind !== 'project' || deny.has(r.meetingId + ':' + r.scopeId)) continue;
    const assigned = labels.get(r.meetingId) ?? new Set<string>();
    assigned.add(r.scopeId);
    labels.set(r.meetingId, assigned);
  }
  const scope = (ids: string[]) => {
    const known = new Set(ids.flatMap((id) => [...(labels.get(id) ?? [])]));
    return known.size === 1 ? [...known][0] : undefined;
  };
  const valid = rows.filter((r) => sample.includes(r.meeting) && scope([r.meeting]));
  const measure = (subset: typeof valid) => {
    const result = {
      known: subset.length,
      prior: 0,
      nearest: 0,
      match: 0,
      withinFive: 0,
      conflict: 0,
      unknown: 0,
      explicitTie: 0,
      relatedConflict: 0,
    };
    for (const r of subset) {
      const actual = scope([r.meeting]);
      if (r.available.some((g) => scope(g) === actual)) result.prior++;
      const first = r.hits.filter((h) => h.score === r.hits[0].score);
      if (first.length > 1) result.explicitTie++;
      const top = first.map((h) => scope(h.members));
      if (top[0] && top.every((id) => id === top[0])) {
        result.nearest++;
        if (top[0] === actual) result.match++;
        else {
          result.conflict++;
          const parent = actual && root(actual);
          if (parent && parent === root(top[0])) result.relatedConflict++;
        }
      } else result.unknown++;
      if (
        (r.hits.length <= 5 && r.hits.some((h) => scope(h.members) === actual)) ||
        (r.hits.length > 5 && r.hits.some((h) => h.score > r.hits[4].score && scope(h.members) === actual))
      )
        result.withinFive++;
    }
    return result;
  };
  return {
    all: measure(valid),
    unnamed: measure(valid.filter((r) => !r.named.includes(scope([r.meeting])!))),
  };
}

// A project-level denominator avoids hiding projects with no evidence behind
// a few high-volume projects. A physical meeting can teach at most one project.
export function projectInventory(
  cards: Awaited<
    ReturnType<typeof import('../../src/modules/meeting-notes/scope/projectCards.js').buildProjectCards>
  >,
  catalog: import('../../src/modules/meeting-notes/scope/businessScope.js').BusinessScope[],
) {
  const active = catalog.filter((s) => s.status === 'active' && s.kind === 'project');
  const counts = active.map((p) => {
    const families = new Set(cards.rows.filter((t) => t.anchor === p.id).map((t) => t.family));
    const independent = [...families].filter(
      (f) => !cards.rows.some((t) => t.family === f && t.anchor && t.anchor !== p.id),
    );
    return {
      count: independent.length,
      description: !!p.description?.trim(),
      alias: !!p.aliases?.some((n) => n.trim() && n.trim() !== p.name.trim()),
    };
  });
  return {
    projects: active.length,
    described: counts.filter((t) => t.description).length,
    aliased: counts.filter((t) => t.alias).length,
    empty: counts.filter((t) => !t.count).length,
    one: counts.filter((t) => t.count === 1).length,
    repeated: counts.filter((t) => t.count >= 2).length,
    noDefinitionOrRepeat: counts.filter((t) => !t.description && t.count < 2).length,
  };
}
