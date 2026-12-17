import { projectExamples } from '../../src/modules/meeting-notes/scope/projectCards.js';
import { defineProjects } from '../../src/modules/meeting-notes/scope/projectDefinitions.js';
export type Results = ReturnType<typeof defineProjects>;
type Reference = { meetingId: string; scopeId: string; kind: string };
export function definitionReport(
  input: Results,
  refs: Reference[],
  deny: ReadonlySet<string>,
  sample: string[],
) {
  const rows = input
    .filter((r) => sample.includes(r.meeting))
    .map((r) => {
      const actual = refs.filter(
        (h) => h.meetingId === r.meeting && h.kind === 'project' && !deny.has(r.meeting + ':' + h.scopeId),
      );
      const id = actual.length === 1 ? actual[0].scopeId : undefined;
      return {
        r,
        id,
        ambiguous: actual.length > 1,
        unnamed: !!id && !r.named.includes(id),
        available: r.definitions.some((d) => d.scope === id),
      };
    });
  function measure(mode: 'proposed' | 'selected' | 'accepted') {
    const stats = { hit: 0, conflict: 0, unknown: 0, unnamedHit: 0, unnamedConflict: 0 };
    for (const { r, id, unnamed, ambiguous } of rows) {
      const pick = r[mode];
      if (!pick || ambiguous || deny.has(r.meeting + ':' + pick)) continue;
      stats[!id ? 'unknown' : id === pick ? 'hit' : 'conflict']++;
      if (unnamed) stats[id === pick ? 'unnamedHit' : 'unnamedConflict']++;
    }
    return stats;
  }
  return {
    eligible: rows.length,
    known: rows.filter((t) => t.id).length,
    available: rows.filter((t) => t.available).length,
    unnamed: rows.filter((t) => t.unnamed).length,
    unnamedAvailable: rows.filter((t) => t.unnamed && t.available).length,
    defined: new Set(rows.flatMap((t) => t.r.definitions.map((d) => d.scope))).size,
    withOwner: new Set(
      rows.flatMap((t) => t.r.definitions.filter((d) => d.delivery.actor).map((d) => d.scope)),
    ).size,
    proposed: measure('proposed'),
    selected: measure('selected'),
    accepted: measure('accepted'),
  };
}

// Post-hoc diagnostic only. Count repeated independent examples in the
// reference partition without passing the reference labels to the learner.
export function projectSupport(
  cards: Parameters<typeof projectExamples>[0],
  refs: (Reference & { boundAt: string; confirmed: boolean })[],
  deny: ReadonlySet<string>,
  sample: string[],
  first: boolean,
) {
  const examples = projectExamples(cards, first);
  const labels = cards.rows.map((row) => ({
    row,
    links: refs.filter(
      (h) => h.kind === 'project' && h.meetingId === row.id && !deny.has(row.id + ':' + h.scopeId),
    ),
  }));
  const counts = {
    known: 0,
    unnamed: 0,
    repeat: 0,
    confirmed: 0,
    anchors: 0,
    unnamedRepeat: 0,
    unnamedConfirmed: 0,
    unnamedAnchors: 0,
  };
  for (const { row: q, links } of labels) {
    if (!sample.includes(q.id) || links.length !== 1) continue;
    const id = links[0].scopeId;
    const unnamed = !q.named.includes(id);
    counts.known++;
    if (unnamed) counts.unnamed++;
    const other = labels.filter((t) => q.family !== t.row.family && (!first || t.row.when < q.when));
    const repeated = (confirmed: boolean) => {
      const byFamily = new Map<string, Set<string>>();
      for (const t of other)
        for (const l of t.links) {
          if (confirmed && (!l.confirmed || !l.boundAt || (first && l.boundAt >= q.when))) continue;
          const set = byFamily.get(t.row.family) ?? new Set<string>();
          set.add(l.scopeId);
          byFamily.set(t.row.family, set);
        }
      return [...byFamily.values()].filter((group) => group.size === 1 && group.has(id)).length >= 2;
    };
    if (repeated(false)) {
      counts.repeat++;
      if (unnamed) counts.unnamedRepeat++;
    }
    if (repeated(true)) {
      counts.confirmed++;
      if (unnamed) counts.unnamedConfirmed++;
    }
    if (examples(q).filter((t) => t.scope === id).length >= 2) {
      counts.anchors++;
      if (unnamed) counts.unnamedAnchors++;
    }
  }
  return counts;
}

// Cold replay only. Count a project once if it satisfies a condition for
// at least one target without the target's own meeting family.
export function definitionInventory(
  index: Parameters<typeof defineProjects>[0],
  catalog: import('../../src/modules/meeting-notes/scope/businessScope.js').BusinessScope[],
) {
  const examples = projectExamples(index.cards, false);
  const repeated = new Set<string>(),
    groundedPairs = new Set<string>();
  for (const q of index.cards.rows) {
    const groups = new Map<string, number>();
    const both = new Map<string, number>();
    for (const e of examples(q)) {
      const d = index.data.get(e.row.id);
      const n = (groups.get(e.scope) ?? 0) + 1;
      groups.set(e.scope, n);
      if (n >= 2) repeated.add(e.scope);
      if (!d?.goal.length || !d.delivery.length) continue;
      const m = (both.get(e.scope) ?? 0) + 1;
      both.set(e.scope, m);
      if (m >= 2) groundedPairs.add(e.scope);
    }
  }
  const defined = new Set(defineProjects(index, false).flatMap((r) => r.definitions.map((d) => d.scope)));
  return {
    repeated: repeated.size,
    groundedPairs: groundedPairs.size,
    distinct: defined.size,
    withoutDescription: catalog.filter((s) => defined.has(s.id) && !s.description?.trim()).length,
  };
}
