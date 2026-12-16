import {
  projectSources,
  projectTimeline,
  readTimelineDates,
  type Sequence,
} from '../../src/modules/meeting-notes/scope/projectTimeline.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
type Ref = { meetingId: string; scopeId: string; kind: string };
type Link = { meeting: string; scope: string };
type Input = Parameters<typeof projectTimeline>;
export function timelineReport<T extends { covered: number }>(
  rows: Sequence[],
  sample: string[],
  refs: Ref[],
  deny: ReadonlySet<string>,
  score: (ids: string[], links: Link[]) => T,
) {
  const open = new Set(sample.filter((id) => !score([id], []).covered));
  const group = rows.filter((r) => open.has(r.meeting));
  const labels = new Map<string, Set<string>>();
  for (const r of refs) {
    if (r.kind !== 'project' || deny.has(r.meetingId + ':' + r.scopeId)) continue;
    const set = labels.get(r.meetingId) ?? new Set<string>();
    set.add(r.scopeId);
    labels.set(r.meetingId, set);
  }
  const actual = (id: string) => {
    const set = labels.get(id);
    return set?.size === 1 ? [...set][0] : undefined;
  };
  const measure = (k: 'accepted' | 'proposed' | 'bracket') => {
    const result = { hit: 0, conflict: 0, unknown: 0, ambiguous: 0, unnamedHit: 0, unnamedConflict: 0 };
    for (const row of group) {
      const p = row[k];
      if (!p || deny.has(row.meeting + ':' + p)) continue;
      const a = actual(row.meeting);
      result[!a ? (labels.has(row.meeting) ? 'ambiguous' : 'unknown') : p === a ? 'hit' : 'conflict']++;
      if (a && !row.named.includes(a)) result[p === a ? 'unnamedHit' : 'unnamedConflict']++;
    }
    return result;
  };
  const pairs = group.flatMap((r) => r.links.map((l) => ({ ...l, meeting: r.meeting })));
  const test = (subset: typeof pairs) => {
    const same = {
      records: new Set(subset.map((r) => r.meeting)).size,
      links: subset.length,
      same: 0,
      different: 0,
      unknown: 0,
    };
    for (const t of subset) {
      const a = actual(t.meeting),
        b = actual(t.other);
      same[!a || !b ? 'unknown' : a === b ? 'same' : 'different']++;
    }
    return same;
  };
  const progress = pairs.filter((t) => t.handover || (t.phase === 'P' && !t.changed));
  const links = group.flatMap((r) =>
    r.accepted && !deny.has(r.meeting + ':' + r.accepted) ? [{ meeting: r.meeting, scope: r.accepted }] : [],
  );
  return {
    after: score(sample, links),
    open: open.size,
    all: test(pairs),
    onTime: test(pairs.filter((p) => p.onTime)),
    progress: test(progress),
    owner: test(progress.filter((t) => t.owner)),
    handover: test(progress.filter((t) => t.handover)),
    anchored: test(progress.filter((t) => t.scope)),
    conflicts: group.filter((t) => t.conflict).length,
    proposed: measure('proposed'),
    bracket: measure('bracket'),
    accepted: measure('accepted'),
  };
}
export async function timelineReplay<T extends { covered: number }>(
  db: SuggestDb,
  ws: string,
  index: Input[1],
  docs: Input[2],
  catalog: Input[3],
  refs: Ref[],
  deny: ReadonlySet<string>,
  score: (first: boolean, ids: string[], extra: Link[]) => T,
  judge: Input[7],
) {
  const dates = await readTimelineDates(
    db,
    ws,
    docs.map((d) => d.id),
  );
  const open = new Set(
    docs
      .filter((d) => !score(true, [d.id], []).covered || !score(false, [d.id], []).covered)
      .map((d) => d.id),
  );
  const rows = await projectTimeline(ws, index, docs, catalog, dates, deny, open, judge);
  return (sample: string[]) => {
    let comparable = 0,
      reversed = 0;
    const eligible = index.cards.rows.filter((r) => sample.includes(r.id) && dates.days.has(r.id));
    for (const a of eligible)
      for (const b of eligible) {
        if (a.family === b.family || a.when >= b.when || dates.days.get(a.id) === dates.days.get(b.id))
          continue;
        comparable++;
        if (dates.days.get(a.id)! > dates.days.get(b.id)!) reversed++;
      }
    const gaps = (first: boolean) =>
      projectGaps(
        index,
        catalog,
        dates.days,
        refs,
        deny,
        sample.filter((id) => !score(first, [id], []).covered),
        first,
      );
    return {
      arrivalGaps: gaps(true),
      backGaps: gaps(false),
      dated: sample.filter((id) => dates.days.has(id)).length,
      comparable,
      reversed,
      checks: rows.checks,
      first: timelineReport(rows.first, sample, refs, deny, (ids, extra) => score(true, ids, extra)),
      back: timelineReport(rows.back, sample, refs, deny, (ids, extra) => score(false, ids, extra)),
    };
  };
}

// Denominators only. Do not use historical membership to generate a prediction.
export function projectGaps(
  index: Input[1],
  catalog: Input[3],
  days: Map<string, string>,
  refs: Ref[],
  deny: ReadonlySet<string>,
  open: string[],
  first: boolean,
) {
  const byProject = new Map<string, number>();
  const directory = new Map(
    catalog.filter((s) => s.kind === 'project' && s.status === 'active').map((s) => [s.id, s]),
  );
  const result = {
    known: 0,
    ambiguous: 0,
    clientOnly: 0,
    noReference: 0,
    unavailable: 0,
    undated: 0,
    none: 0,
    one: 0,
    repeated: 0,
    described: 0,
    noProfile: 0,
  };
  for (const id of new Set(open)) {
    const valid = refs.filter((r) => r.meetingId === id && !deny.has(id + ':' + r.scopeId));
    const projects = new Set(valid.filter((r) => r.kind === 'project').map((s) => s.scopeId));
    if (!projects.size) {
      if (valid.some((r) => r.kind === 'client')) result.clientOnly++;
      else result.noReference++;
      continue;
    }
    if (projects.size > 1) {
      result.ambiguous++;
      continue;
    }
    result.known++;
    const [p] = projects;
    byProject.set(p, (byProject.get(p) ?? 0) + 1);
    const scope = directory.get(p);
    const q = index.cards.rows.find((r) => r.id === id);
    if (!scope || !q || (first && (!scope.createdAt || scope.createdAt >= q.when))) {
      result.unavailable++;
      continue;
    }
    const day = days.get(id);
    if (!day) {
      result.undated++;
      continue;
    }
    const sources = projectSources(index.cards.rows, q, first, deny);
    const support = new Set<string>();
    for (const r of index.cards.rows) {
      const other = days.get(r.id);
      if (sources.get(r.id) !== p || !other || other === day || (first && other >= day)) continue;
      const record = index.data.get(r.id);
      if (record?.goal.length && record.actions.length) support.add(r.family);
    }
    if (scope.description?.trim()) result.described++;
    else if (!support.size) result.noProfile++;
    result[support.size > 1 ? 'repeated' : support.size ? 'one' : 'none']++;
  }
  const counts = [...byProject.values()].sort((a, b) => b - a);
  return { ...result, projects: counts.length, topThree: counts.slice(0, 3).reduce((a, b) => a + b, 0) };
}
