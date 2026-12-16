import type { projectAffinity } from '../../src/modules/meeting-notes/scope/projectAffinity.js';
import { spokenDirectory } from '../../src/modules/meeting-notes/scope/spokenParties.js';
import type { Review } from '../../src/modules/meeting-notes/scope/projectBoundaries.js';
type Args = Parameters<typeof projectAffinity>;
type Ref = { meetingId: string; kind: string; scopeId: string; boundAt?: string; confirmed?: boolean };
type Catalog = (Args[2][number] & { parent?: string | null })[];
const clean = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
const unique = <T>(xs: T[]) => [...new Set(xs)];

// No feedback is exposed to the scorer. Reconstruct the previous mention
// cohorts after freezing predictions so the error set cannot influence retrieval.
export function affinityReport(
  ws: string,
  docs: Args[1],
  catalog: Catalog,
  blocked: string[],
  deny: Args[4],
  coverage: { first: Set<string>; back: Set<string> },
  frozen: Awaited<ReturnType<typeof projectAffinity>>,
  refs: Ref[],
  reviews: Review[],
  holdout: string[],
) {
  const subjects = catalog.filter((s) => s.workspace === ws);
  const byId = new Map(subjects.map((s) => [s.id, s]));
  const inputs = docs.filter((d) => d.workspace === ws);
  function phase(first: boolean) {
    const covered = first ? coverage.first : coverage.back;
    const predictions = first ? frozen.first : frozen.back;
    const projects = spokenDirectory(
      first ? subjects.map((s) => ({ ...s, aliases: [] })) : subjects,
      blocked,
      'project',
    ).parties;
    const rows = inputs
      .filter((d) => !covered.has(d.id))
      .map((d) => {
        const text = clean(d.text);
        const names = projects.filter(({ s, locate }) => {
          const at = byId.get(s.id)?.createdAt;
          return (
            s.status === 'active' &&
            !deny.has(d.id + ':' + s.id) &&
            (!first || (!!at && at < d.when)) &&
            locate(text)
          );
        });
        const named = names.length === 1 ? byId.get(names[0].s.id) : undefined;
        const labels = refs.filter(
          (t) => t.kind === 'project' && t.meetingId === d.id && !deny.has(d.id + ':' + t.scopeId),
        );
        const ids = unique(labels.map((t) => t.scopeId));
        const actual = ids.length === 1 ? byId.get(ids[0]) : undefined;
        const reviewed = reviews.some(
          (t) => t.workspace === ws && t.meeting === d.id && t.scope === actual?.id && t.accepted,
        );
        const earlier =
          !!actual &&
          reviews.some(
            (t) =>
              t.workspace === ws &&
              t.accepted &&
              t.at &&
              t.at < d.when &&
              t.scope === actual.id &&
              inputs.some(
                (o) =>
                  o.id === t.meeting &&
                  o.when &&
                  o.when < d.when &&
                  (o.family ?? o.id) !== (d.family ?? d.id) &&
                  !deny.has(o.id + ':' + t.scope),
              ),
          );
        const family =
          !!actual &&
          !!named &&
          (actual.parent === named.id ||
            named.parent === actual.id ||
            (!!actual.parent && actual.parent === named.parent));
        return {
          d,
          ids,
          actual,
          named,
          reviewed,
          earlier,
          family,
          actor: labels.some((t) => t.confirmed),
          early: !!actual?.createdAt && actual.createdAt < d.when,
          alias: actual?.aliases?.some((a) => text.includes(clean(a))),
          row: predictions.find((p) => p.meeting === d.id),
        };
      });
    function metrics(items: typeof rows) {
      const tally = (
        field:
          | 'raw'
          | 'ranked'
          | 'consensus'
          | 'accepted'
          | 'nearest'
          | 'witnessed'
          | 'repeated'
          | 'checked'
          | 'anchored',
      ) => {
        const out = {
          selected: 0,
          hit: 0,
          conflict: 0,
          unknown: 0,
          ambiguous: 0,
          reviewedHit: 0,
          projects: 0,
        };
        const found = new Set<string>();
        for (const x of items) {
          const chosen = x.row?.[field];
          if (!chosen || deny.has(x.d.id + ':' + chosen)) continue;
          out.selected++;
          if (!x.ids.length) out.unknown++;
          else if (x.ids.length > 1) out.ambiguous++;
          else if (x.actual?.id === chosen) {
            out.hit++;
            found.add(chosen);
            if (x.reviewed) out.reviewedHit++;
          } else out.conflict++;
        }
        out.projects = found.size;
        return out;
      };
      const count = (fn: (x: (typeof rows)[number]) => unknown) => items.filter(fn).length;
      const actual = unique(items.flatMap((x) => (x.actual ? [x.actual.id] : [])));
      return {
        total: items.length,
        projects: actual.length,
        largest: Math.max(0, ...actual.map((p) => count((x) => x.actual?.id === p))),
        reviewed: count((x) => x.reviewed),
        actor: count((x) => x.actor),
        earlier: count((x) => x.earlier),
        alias: count((x) => x.alias),
        description: count((x) => x.actual?.description),
        related: count((x) => x.family),
        work: count((x) => x.row && x.row.actions >= 2),
        focus: count((x) => x.d.goals.length),
        top3: count((x) => x.actual && x.row?.top.includes(x.actual.id)),
        raw: tally('raw'),
        ranked: tally('ranked'),
        consensus: tally('consensus'),
        accepted: tally('accepted'),
        nearest: tally('nearest'),
        witnessed: tally('witnessed'),
        repeated: tally('repeated'),
        checked: tally('checked'),
        anchored: tally('anchored'),
      };
    }
    const wrong = rows.filter((x) => x.actual && x.named && x.actual.id !== x.named.id);
    const all = metrics(rows);
    return {
      baseline: covered.size,
      simulated: covered.size + all.accepted.selected,
      all,
      anchoredSimulation: covered.size + all.anchored.selected,
      single: metrics(rows.filter((x) => x.named)),
      existingConflict: metrics(wrong.filter((x) => x.early)),
      late: wrong.filter((x) => !x.early).length,
      correctMention: metrics(rows.filter((x) => x.actual && x.actual.id === x.named?.id)),
      held: metrics(rows.filter((x) => holdout.includes(x.d.id))),
      noMention: metrics(
        rows.filter(
          (x) =>
            x.actual &&
            ![x.actual.name, ...(x.actual.aliases ?? [])].some((a) => clean(x.d.text).includes(clean(a))),
        ),
      ),
    };
  }
  return { total: inputs.length, first: phase(true), back: phase(false) };
}
