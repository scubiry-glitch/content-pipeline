import type { businessMemory } from './models/businessMemory.js';
import type { LanguageInput } from '../../src/modules/meeting-notes/scope/projectLanguage.js';
import { transcriptMentions } from '../../scripts/knowledge/meeting-project-recall.js';
import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';

type Rows = ReturnType<Awaited<ReturnType<typeof businessMemory>>>;
const counts = () => ({
  hit: 0,
  conflict: 0,
  unknown: 0,
  abstain: 0,
  same: 0,
  possible: 0,
  indexed: 0,
  pool: 0,
});

export function searchIndex(shortlist: string[], pool: string[]) {
  return shortlist.length ? pool.filter((id) => !shortlist.includes(id)).slice(0, 12) : [];
}

// Retrospective diagnostics only. Never return a proposal, source pointer or label.
// Hold out the same feedback batches and freeze the retrieval order before grading.
export function projectAccess(
  input: LanguageInput,
  base: Record<'first' | 'back', Proposal[]>,
  frozen: Rows,
  refreshed: Rows,
) {
  const x = { ...input, roots: new Set<string>() };
  const first = freezeStack(x, [{ name: 'base', rows: base.first }], true);
  const back = freezeStack(x, [{ name: 'base', rows: base.back }], false);
  const mentions = transcriptMentions(input);
  const labels = new Map<string, Set<string>>();
  for (const r of first.refs) {
    if (r.kind !== 'project' || !first.docs.has(r.meetingId)) continue;
    const ids = labels.get(r.meetingId) ?? new Set<string>();
    ids.add(r.scopeId);
    labels.set(r.meetingId, ids);
  }
  const single = (id: string) => {
    const ids = labels.get(id);
    return ids?.size === 1 ? [...ids][0] : undefined;
  };
  const later = new Map(refreshed.map((r) => [r.meeting, r]));
  const rows = frozen.map((r) => {
    const id = r.meeting;
    const next = later.get(id);
    if (!next || !r.project.assignments || !next.project.assignments) throw Error('missing replay trace');
    const truth = single(id);
    const scope = truth && first.active.get(truth);
    // Never replace an old source with a new version in the fixed arm.
    function check({ shortlist, nearest, pool }: Rows[number]['links'], assignments: Map<string, string>) {
      const value = nearest && assignments.get(nearest);
      const vote = !value ? 'abstain' : !truth ? 'unknown' : value === truth ? 'hit' : 'conflict';
      const match = (source: string) => !!truth && assignments.get(source) === truth;
      return {
        vote,
        same: !!truth && shortlist.some((source) => single(source) === truth),
        possible: shortlist.some(match),
        indexed: shortlist.some(match) || searchIndex(shortlist, pool).some(match),
        pool: pool.some(match),
      } as const;
    }
    const when = first.docs.get(id)?.when;
    return {
      id,
      noReference: !labels.has(id),
      multiple: (labels.get(id)?.size ?? 0) > 1,
      notRegistered: !!(scope && scope.createdAt && when && scope.createdAt >= when),
      undated: !!scope && (!scope.createdAt || !when),
      unnamed: !!scope && !mentions(id, scope),
      first: check(r.links, r.project.assignments),
      delayed: check(r.links, next.project.assignments),
      back: check(next.links, next.project.assignments),
    };
  });
  function summarize(sample: typeof rows) {
    const out = {
      total: sample.length,
      noReference: 0,
      multiple: 0,
      notRegistered: 0,
      undated: 0,
      first: counts(),
      delayed: counts(),
      back: counts(),
      gainedWaiting: 0,
      lostWaiting: 0,
      gainedSearch: 0,
      lostSearch: 0,
    };
    for (const r of sample) {
      for (const k of ['noReference', 'multiple', 'notRegistered', 'undated'] as const) if (r[k]) out[k]++;
      for (const k of ['first', 'delayed', 'back'] as const) {
        const a = r[k];
        out[k][a.vote]++;
        if (a.same) out[k].same++;
        if (a.possible) out[k].possible++;
        if (a.indexed) out[k].indexed++;
        if (a.pool) out[k].pool++;
      }
      if (!r.first.possible && r.delayed.possible) out.gainedWaiting++;
      if (r.first.possible && !r.delayed.possible) out.lostWaiting++;
      if (!r.delayed.possible && r.back.possible) out.gainedSearch++;
      if (r.delayed.possible && !r.back.possible) out.lostSearch++;
    }
    return out;
  }
  const early = rows.filter((r) => !first.kept.has(r.id));
  const late = rows.filter((r) => !back.kept.has(r.id));
  return {
    all: summarize(rows),
    firstBlank: summarize(early),
    backBlank: summarize(late),
    unnamedFirstBlank: summarize(early.filter((r) => r.unnamed && input.finished.has(r.id))),
    unnamedBackBlank: summarize(late.filter((r) => r.unnamed)),
  };
}
