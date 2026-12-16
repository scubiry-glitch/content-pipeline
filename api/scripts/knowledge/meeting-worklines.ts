import type { projectWorklines } from '../../src/modules/meeting-notes/scope/projectWorklines.js';
export type Worklines = ReturnType<typeof projectWorklines>;
type Reference = { meetingId: string; kind: string; scopeId: string };

// Freeze action neighbours before this point. References only evaluate
// whether a retrieved delivery is specific to a single project.
export function lineReport(input: Worklines, refs: Reference[], deny: ReadonlySet<string>, sample: string[]) {
  const ids = new Set(sample);
  const labels = new Map<string, Set<string>>();
  const clients = new Map<string, Set<string>>();
  for (const r of refs) {
    if (!['project', 'client'].includes(r.kind) || deny.has(r.meetingId + ':' + r.scopeId)) continue;
    const target = r.kind === 'project' ? labels : clients;
    const group = target.get(r.meetingId) ?? new Set<string>();
    group.add(r.scopeId);
    target.set(r.meetingId, group);
  }
  const rows = input.filter((r) => ids.has(r.meeting));
  const check = (mode: 'proposed' | 'selected' | 'accepted' | 'witnessed') => {
    const stats = { hit: 0, conflict: 0, unknown: 0, unnamedHit: 0, unnamedConflict: 0 };
    for (const r of rows) {
      const scope = r[mode];
      const actual = labels.get(r.meeting);
      if (!scope || deny.has(r.meeting + ':' + scope) || (actual && actual.size > 1)) continue;
      if (!actual) {
        stats.unknown++;
        continue;
      }
      const hit = actual.has(scope);
      stats[hit ? 'hit' : 'conflict']++;
      if (!r.named.includes([...actual][0])) stats[hit ? 'unnamedHit' : 'unnamedConflict']++;
    }
    return stats;
  };
  type Line = Worklines[number]['lines'][number];
  type Source = Line['sources'][number];
  const observe = (keep: (l: Line, s: Source, lines: Line[], meeting: string) => boolean) =>
    rows.flatMap((r) => {
      const actual = labels.get(r.meeting);
      if (actual?.size !== 1) return [];
      const id = [...actual][0];
      const lines = r.lines.flatMap((l) => {
        const sources = l.sources.flatMap((s) => {
          if (!keep(l, s, r.lines, r.meeting)) return [];
          const label = labels.get(s.meeting);
          return label?.size === 1 ? [label.has(id)] : [];
        });
        return sources.length ? [sources] : [];
      });
      if (!lines.length) return [];
      const all = lines.flat();
      return [
        {
          unnamed: !r.named.includes(id),
          same: all.every(Boolean),
          mixed: all.includes(true) && all.includes(false),
          different: !all.includes(true),
          distinct: lines.filter((l) => l.every(Boolean)).length >= 2,
        },
      ];
    });
  const known = new Set<string>(),
    recurring = new Set<string>(),
    separate = new Set<string>(),
    crossProject = new Set<string>();
  for (const row of rows) {
    const label = labels.get(row.meeting);
    if (label?.size !== 1) continue;
    const id = [...label][0];
    known.add(id);
    const local = row.lines.filter((line) => {
      const peers = line.sources.map((s) => labels.get(s.meeting)).filter((group) => group?.size === 1);
      if (peers.some((p) => !p!.has(id))) crossProject.add(id);
      return peers.length > 0 && peers.every((p) => p!.has(id));
    });
    if (local.length) recurring.add(id);
    if (
      local.some((l) =>
        local.some(
          (r) => l.key !== r.key && l.statement !== r.statement && !l.terms.some((t) => r.terms.includes(t)),
        ),
      )
    )
      separate.add(id);
  }
  const observations = observe(() => true);
  const owner = observe((l, s) => s.sameOwner);
  const sharedClient = observe((_l, s, _lines, meeting) =>
    [...(clients.get(meeting) ?? [])].some((id) => clients.get(s.meeting)?.has(id)),
  );
  // A pair of actions must be different at both ends. Two versions of a
  // meeting cannot jointly satisfy the second-action requirement.
  const bundle = observe((l, s, lines) =>
    lines.some(
      (other) =>
        l.key !== other.key &&
        l.statement !== other.statement &&
        !l.terms.some((t) => other.terms.includes(t)) &&
        other.sources.some((p) => s.meeting === p.meeting && s.key !== p.key && s.statement !== p.statement),
    ),
  );
  const count = (values: typeof observations) => ({
    comparable: values.length,
    same: values.filter((t) => t.same).length,
    mixed: values.filter((t) => t.mixed).length,
    different: values.filter((t) => t.different).length,
    multipleAligned: values.filter((t) => t.distinct).length,
  });
  return {
    projects: {
      known: known.size,
      recurring: recurring.size,
      separate: separate.size,
      crossProject: crossProject.size,
    },
    eligible: rows.length,
    actions: rows.reduce((n, r) => n + r.actions, 0),
    grounded: rows.filter((r) => r.actions).length,
    withLines: rows.filter((r) => r.lines.length).length,
    withMultiple: rows.filter((r) => r.lines.length >= 2).length,
    withOwner: rows.filter((r) => r.lines.some((l) => l.sources.some((s) => s.sameOwner))).length,
    twoVotes: rows.filter((r) => r.lines.some((l) => l.repeated)).length,
    ...count(observations),
    bundle: count(bundle),
    sharedClient: count(sharedClient),
    unnamedSharedClient: count(sharedClient.filter((t) => t.unnamed)),
    owner: count(owner),
    unnamedBundle: count(bundle.filter((t) => t.unnamed)),
    unnamed: count(observations.filter((t) => t.unnamed)),
    proposed: check('proposed'),
    selected: check('selected'),
    accepted: check('accepted'),
    witnessed: check('witnessed'),
  };
}
