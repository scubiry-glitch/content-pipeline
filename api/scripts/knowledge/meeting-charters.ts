import type { BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import type { matchResponsibilities } from '../../src/modules/meeting-notes/scope/responsibilityMatch.js';
import type { matchCharters } from '../../src/modules/meeting-notes/scope/projectCharters.js';
type Ref = { meetingId: string; kind: string; scopeId: string };
type Docs = Parameters<typeof matchCharters>[1];
const clean = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();

// No predicted label is propagated from a backfilled source to an earlier
// query. Peer identity and membership are only looked up for scoring.
export function charterReport(
  ws: string,
  docs: Docs,
  scopes: (BusinessScope & { createdAt?: string; updatedAt?: string })[],
  deny: ReadonlySet<string>,
  coverage: { first: Set<string>; back: Set<string> },
  frozen: ReturnType<typeof matchCharters>,
  teams: Awaited<ReturnType<typeof matchResponsibilities>>,
  refs: Ref[],
  held: string[],
) {
  const visible = docs.filter((d) => d.workspace === ws);
  const labels = new Map<string, Set<string>>();
  for (const r of refs) {
    if (r.kind !== 'project' || deny.has(r.meetingId + ':' + r.scopeId)) continue;
    const ids = labels.get(r.meetingId) ?? new Set<string>();
    ids.add(r.scopeId);
    labels.set(r.meetingId, ids);
  }
  function phase(first: boolean) {
    const covered = first ? coverage.first : coverage.back;
    const choices = new Map((first ? frozen.first : frozen.back).map((x) => [x.meeting, x]));
    const peers = new Map((first ? teams.first : teams.back).map((x) => [x.meeting, x]));
    const open = visible
      .filter((d) => !covered.has(d.id))
      .map((d) => {
        const t = peers.get(d.id);
        const ids = labels.get(d.id) ?? new Set<string>();
        const actual = ids.size === 1 ? [...ids][0] : undefined;
        const p = scopes.find((s) => s.kind === 'project' && s.id === actual);
        const text = clean(d.text);
        const hidden =
          !!p && ![p.name, ...(p.aliases ?? [])].some((n) => clean(n) && text.includes(clean(n)));
        const same =
          !!actual && !!t?.crew && labels.get(t.crew)?.size === 1 && labels.get(t.crew)?.has(actual);
        const existing = p?.status === 'active' && (!first || (!!p.createdAt && p.createdAt < d.when));
        const described = existing && !!p?.description?.trim();
        const versioned = described && (!first || (!!p?.updatedAt && p.updatedAt < d.when));
        return {
          existing,
          described,
          versioned,
          d,
          ids,
          actual,
          hidden,
          same,
          team: t?.crew,
          choice: { ...choices.get(d.id), name: t?.crewName },
        };
      });
    function metrics(rows: typeof open) {
      function tally(
        field:
          | 'filtered'
          | 'filteredTeam'
          | 'spoken'
          | 'teamProfile'
          | 'distinctive'
          | 'single'
          | 'declared'
          | 'learned'
          | 'crew'
          | 'checked'
          | 'name',
      ) {
        const data = { selected: 0, hit: 0, conflict: 0, unknown: 0, ambiguous: 0, projects: 0 };
        const projects = new Set<string>();
        for (const r of rows) {
          const id = r.choice[field];
          if (!id || deny.has(r.d.id + ':' + id)) continue;
          data.selected++;
          if (!r.ids.size) data.unknown++;
          else if (r.ids.size !== 1) data.ambiguous++;
          else if (r.actual === id) {
            data.hit++;
            projects.add(id);
          } else data.conflict++;
        }
        data.projects = projects.size;
        return data;
      }
      return {
        total: rows.length,
        uniqueReference: rows.filter((r) => r.actual).length,
        existing: rows.filter((r) => r.existing).length,
        described: rows.filter((r) => r.described).length,
        versioned: rows.filter((r) => r.versioned).length,
        pairs: rows.filter((r) => r.choice.pairs).length,
        descriptions: rows.filter((r) => r.choice.profiles).length,
        competing: rows.filter((r) => r.choice.competing).length,
        same: rows.filter((r) => r.same).length,
        filtered: tally('filtered'),
        filteredTeam: tally('filteredTeam'),
        spoken: tally('spoken'),
        teamProfile: tally('teamProfile'),
        distinctive: tally('distinctive'),
        single: tally('single'),
        declared: tally('declared'),
        learned: tally('learned'),
        crew: tally('crew'),
        checked: tally('checked'),
        name: tally('name'),
      };
    }
    const all = metrics(open);
    return {
      baseline: covered.size,
      simulated: covered.size + all.checked.selected,
      filteredSimulation: covered.size + all.filteredTeam.selected,
      all,
      hidden: metrics(open.filter((x) => x.hidden)),
      crew: metrics(open.filter((x) => x.hidden && x.team)),
      held: metrics(open.filter((x) => held.includes(x.d.id))),
    };
  }
  return { total: visible.length, first: phase(true), back: phase(false) };
}
