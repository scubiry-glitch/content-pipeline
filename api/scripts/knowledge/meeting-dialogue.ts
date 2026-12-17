import {
  dialogueReach,
  resolveRoles,
  type dialogueRoles,
} from '../../src/modules/meeting-notes/scope/dialogueRoles.js';
import type { formProjects, Formation } from '../../src/modules/meeting-notes/scope/projectFormation.js';

type Ref = { meetingId: string; scopeId: string; kind: string };
type Evidence = Awaited<ReturnType<typeof dialogueRoles>>;
type Links = Evidence['links'];
const unique = <T>(xs: T[]) => [...new Set(xs)];
export function dialogueReport(
  ws: string,
  docs: { id: string }[],
  scopes: Parameters<typeof resolveRoles>[2],
  deny: ReadonlySet<string>,
  evidence: Evidence,
  frozen: Awaited<ReturnType<typeof formProjects>>,
  coverage: { first: Set<string>; back: Set<string> },
  refs: Ref[],
  holdout: string[],
) {
  const labels = (m: string, k: string) =>
    unique(
      refs
        .filter((r) => r.meetingId === m && r.kind === k && !deny.has(m + ':' + r.scopeId))
        .map((r) => r.scopeId),
    );
  const { windows, adjacent, links } = evidence;
  const accepted = links.filter((l) => l.verified && l.workspace === ws);
  function tally(rows: ReturnType<typeof resolveRoles>, kind: string) {
    const selected = rows.filter((l) => l.kind === kind);
    const stats = { total: 0, hit: 0, conflict: 0, unknown: 0, ambiguous: 0 };
    for (const meeting of unique(selected.map((l) => l.meeting))) {
      const actual = labels(meeting, kind);
      const proposed = unique(selected.filter((l) => l.meeting === meeting).map((l) => l.scope));
      stats.total++;
      if (!actual.length) stats.unknown++;
      else if (kind === 'project' && actual.length !== 1) stats.ambiguous++;
      else if (proposed.every((p) => actual.includes(p))) stats.hit++;
      else stats.conflict++;
    }
    return stats;
  }
  function auditPairs(pairs: Formation[], roles: Links) {
    const groups = { agree: [] as Formation[], different: [] as Formation[], missing: [] as Formation[] };
    for (const p of pairs.filter((p) => p.agreed && p.workspace === ws)) {
      const candidates = (m: string) => roles.filter((l) => l.meeting === m && p.nodes.includes(l.key));
      const a = candidates(p.meeting),
        b = candidates(p.prior);
      const overlap = a.some((x) => b.some((y) => x.role === y.role && x.name === y.name));
      const comparable = a.some((x) => b.some((y) => x.role === y.role));
      groups[overlap ? 'agree' : comparable ? 'different' : 'missing'].push(p);
    }
    return Object.fromEntries(
      Object.entries(groups).map(([k, v]) => {
        const result = { total: v.length, same: 0, conflict: 0, unknown: 0 };
        for (const l of v) {
          const a = labels(l.meeting, 'project'),
            b = labels(l.prior, 'project');
          if (a.length !== 1 || b.length !== 1) result.unknown++;
          else if (a[0] === b[0]) result.same++;
          else result.conflict++;
        }
        return [k, result];
      }),
    );
  }
  function phase(first: boolean) {
    const baseline = first ? coverage.first : coverage.back;
    const resolved = resolveRoles(ws, accepted, scopes, first, deny);
    const additions = resolved.filter((l) => !baseline.has(l.meeting));
    const total = (r: typeof resolved) => unique(r.map((l) => l.meeting)).length;
    const phasePairs = first ? frozen.first : frozen.back;
    const metric = (r: typeof resolved) => ({
      meetings: total(r),
      project: tally(r, 'project'),
      client: tally(r, 'client'),
    });
    return {
      baseline: baseline.size,
      simulated: baseline.size + total(additions),
      all: metric(resolved),
      added: metric(additions),
      heldAdded: metric(additions.filter((l) => holdout.includes(l.meeting))),
      adjacentOnly: total(
        additions.filter((l) => !additions.some((t) => t.meeting === l.meeting && !t.adjacent)),
      ),
      pairs: auditPairs(phasePairs, accepted),
      unverifiedPairs: auditPairs(phasePairs, links),
    };
  }
  return {
    meetings: docs.length,
    windows,
    adjacent,
    classified: links.length,
    controls: links.filter((l) => l.control).length,
    supported: links.filter((l) => l.supported).length,
    both: links.filter((l) => l.supported && l.insensitive).length,
    verified: accepted.length,
    adjacentVerified: accepted.filter((l) => l.adjacent).length,
    distinct: unique(accepted.map((l) => l.meeting)).length,
    first: phase(true),
    back: phase(false),
  };
}

type Reach = Parameters<typeof dialogueReach>;
// Score mention-only retrieval after freezing all candidates. No labels in the predictor.
export function reachReport(
  ws: string,
  docs: Reach[1],
  anchors: Reach[2],
  claims: Reach[3],
  blocked: string[],
  scopes: Reach[5],
  deny: Reach[6],
  coverage: Reach[7],
  refs: Ref[],
) {
  const first = new Map<string, string[]>(),
    back = new Map<string, string[]>();
  const results = dialogueReach(ws, docs, anchors, claims, blocked, scopes, deny, coverage, (early, m, p) =>
    (early ? first : back).set(m, p),
  );
  const score = (rows: typeof first) => {
    const r = {
      one: 0,
      many: 0,
      top: 0,
      hit: 0,
      conflict: 0,
      unknown: 0,
      ambiguous: 0,
      anyCorrect: 0,
      conflictAvailable: 0,
      conflictLate: 0,
      conflictUndated: 0,
    };
    const freq = new Map<string, number>();
    for (const [m, ids] of rows) {
      if (!ids.length) continue;
      for (const id of ids) freq.set(id, (freq.get(id) ?? 0) + 1);
      const actual = unique(
        refs
          .filter((t) => t.meetingId === m && t.kind === 'project' && !deny.has(m + ':' + t.scopeId))
          .map((t) => t.scopeId),
      );
      if (actual.length === 1 && ids.includes(actual[0])) r.anyCorrect++;
      if (ids.length !== 1) {
        r.many++;
        continue;
      }
      r.one++;
      if (!actual.length) r.unknown++;
      else if (actual.length > 1) r.ambiguous++;
      else if (actual[0] === ids[0]) r.hit++;
      else {
        r.conflict++;
        const when = docs.find((d) => d.id === m)?.when;
        const created = scopes.find((s) => s.id === actual[0])?.createdAt;
        if (!when || !created) r.conflictUndated++;
        else if (created < when) r.conflictAvailable++;
        else r.conflictLate++;
      }
    }
    r.top = Math.max(0, ...freq.values());
    return r;
  };
  return {
    total: results.total,
    first: { ...results.first, mention: score(first) },
    back: { ...results.back, mention: score(back) },
  };
}
