import { selectProgress, type Progress } from '../../src/modules/meeting-notes/scope/projectProgress.js';
type Link = { meeting: string; scope: string };
type Reference = { meetingId: string; scopeId: string; kind: string };

export function progressReport<T extends { covered: number }>(
  ids: string[],
  rows: Progress[],
  first: boolean,
  refs: Reference[],
  deny: ReadonlySet<string>,
  score: (sample: string[], links: Link[]) => T,
) {
  const open = new Set(ids.filter((id) => !score([id], []).covered));
  const candidates = rows.filter(
    (r) => open.has(r.meeting) && (!first || r.existing) && !deny.has(r.meeting + ':' + r.scope),
  );
  const strict = selectProgress(candidates, first);
  const after = score(ids, strict);
  const labels = new Map<string, Set<string>>();
  for (const r of refs) {
    if (r.kind !== 'project' || deny.has(r.meetingId + ':' + r.scopeId)) continue;
    const set = labels.get(r.meetingId) ?? new Set<string>();
    set.add(r.scopeId);
    labels.set(r.meetingId, set);
  }
  const measure = (xs: Link[]) => {
    const out = { hit: 0, conflict: 0, unknown: 0, ambiguous: 0 };
    for (const x of xs) {
      const actual = labels.get(x.meeting);
      out[!actual ? 'unknown' : actual.size > 1 ? 'ambiguous' : actual.has(x.scope) ? 'hit' : 'conflict']++;
    }
    return out;
  };
  const counts = (xs: Progress[]) => ({
    mentions: measure(xs),
    focus: measure(xs.filter((x) => x.focused)),
    action: measure(xs.filter((x) => x.namedAction)),
    matched: measure(xs.filter((x) => x.options)),
    advance: measure(xs.filter((x) => x.advances)),
    objective: measure(xs.filter((x) => x.proofs.length)),
  });
  return {
    after,
    open: open.size,
    candidates: new Set(candidates.map((r) => r.meeting)).size,
    canonical: counts(candidates.filter((r) => r.canonical)),
    alias: counts(candidates.filter((r) => !r.canonical)),
    strict: measure(strict),
    any: measure(selectProgress(candidates, first, 'any')),
    direct: measure(selectProgress(candidates, first, 'direct')),
    focus: measure(selectProgress(candidates, first, 'focus')),
    dual: measure(selectProgress(candidates, first, 'dual')),
    contested: new Set(
      candidates
        .filter(
          (r) =>
            r.proofs.length &&
            candidates.some((t) => t.meeting === r.meeting && t.scope !== r.scope && t.proofs.length),
        )
        .map((r) => r.meeting),
    ).size,
  };
}
