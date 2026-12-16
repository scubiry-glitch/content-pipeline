import {
  growProjects,
  type formProjects,
  type Formation,
} from '../../src/modules/meeting-notes/scope/projectFormation.js';
import type { BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
type Ref = { kind: string; meetingId: string; scopeId: string };
type Doc = { id: string; family?: string; when: string };
type Scope = BusinessScope & { createdAt?: string };
const distinct = <T>(xs: T[]) => [...new Set(xs)];
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();

// Only the evaluator is allowed to see eventual names, catalog dates or
// membership. Matching a meeting pair is not evidence of an exact identity.
export function formationReport(
  frozen: Awaited<ReturnType<typeof formProjects>>,
  docs: Doc[],
  scopes: Scope[],
  refs: Ref[],
  deny: ReadonlySet<string>,
  holdout: string[],
) {
  const labels = new Map<string, string[]>();
  for (const r of refs) {
    if (r.kind !== 'project' || deny.has(r.meetingId + ':' + r.scopeId)) continue;
    labels.set(r.meetingId, distinct([...(labels.get(r.meetingId) ?? []), r.scopeId]));
  }
  const label = (m: string) => (labels.get(m)?.length === 1 ? labels.get(m)![0] : undefined);
  const projects = scopes.filter((s) => s.kind === 'project' && s.status === 'active');
  const project = (id: string) => projects.find((s) => s.id === label(id));
  const early = docs.filter((d) => d.when && d.when < (project(d.id)?.createdAt ?? ''));
  function phase(xs: Doc[], links: Formation[]) {
    const selected = new Set(xs.map((x) => x.id));
    const ranked = links.filter((x) => selected.has(x.meeting));
    const approved = ranked.filter((x) => x.agreed);
    const supported = approved.filter((x) => x.concordant && (x.common >= 2 || x.sharedOwner));
    const origins = xs.filter(
      (x) =>
        label(x.id) &&
        docs.some(
          (o) =>
            o.when &&
            o.when < x.when &&
            (o.family ?? o.id) !== (x.family ?? x.id) &&
            label(o.id) === label(x.id),
        ),
    );
    const tally = (items: Formation[]) => {
      const count = { same: 0, conflict: 0, noTarget: 0, noSource: 0, ambiguous: 0 };
      const found = new Set<string>();
      for (const l of items) {
        if ([l.meeting, l.prior].some((id) => (labels.get(id)?.length ?? 0) > 1)) {
          count.ambiguous++;
          continue;
        }
        const a = label(l.meeting),
          b = label(l.prior);
        if (!a) count.noTarget++;
        else if (!b) count.noSource++;
        else if (a !== b) count.conflict++;
        else {
          count.same++;
          found.add(a);
        }
      }
      return { total: items.length, ...count, projects: found.size };
    };
    // Same query set. A time-only predictor does not get to select
    // records that happen to have a usable eventual project.
    const chronological = approved.flatMap((l) => {
      const q = xs.find((d) => d.id === l.meeting)!;
      const [nearest, runner] = docs
        .filter((d) => d.when && d.when < q.when && (d.family ?? d.id) !== (q.family ?? q.id))
        .sort((a, b) => b.when.localeCompare(a.when));
      if (!nearest || nearest.when === runner?.when) return [];
      return [{ ...l, prior: nearest.id }];
    });
    const named = { total: 0, matched: 0, conflict: 0, unresolved: 0, unknown: 0, blocked: 0 };
    for (const p of approved) {
      if (!p.name) continue;
      named.total++;
      const candidates = scopes.filter((s) => [s.name, ...(s.aliases ?? [])].some((v) => norm(v) === p.name));
      if (
        candidates.some(
          (s) =>
            s.kind !== 'project' ||
            s.status !== 'active' ||
            [p.meeting, p.prior].some((m) => deny.has(m + ':' + s.id)),
        )
      ) {
        named.blocked++;
        continue;
      }
      if (candidates.length !== 1) {
        named.unresolved++;
        continue;
      }
      const actual = [label(p.meeting), label(p.prior)];
      if (actual.some((s) => s && s !== candidates[0].id)) named.conflict++;
      else if (actual.some((s) => !s)) named.unknown++;
      else named.matched++;
    }
    return {
      total: xs.length,
      projects: distinct(xs.flatMap((d) => label(d.id) ?? [])).length,
      eligible: origins.length,
      possible: distinct(origins.map((x) => label(x.id))).length,
      ranked: tally(ranked),
      approved: tally(approved),
      chronological: tally(chronological),
      supported: tally(supported),
      recalled: tally(approved).projects,
      named,
    };
  }
  return {
    growth: forecastGrowth(frozen.first, label, (p) => projects.find((s) => s.id === p)?.createdAt),
    eligible: frozen.eligible,
    pairs: frozen.pairs,
    early: phase(early, frozen.first),
    first: phase(docs, frozen.first),
    back: phase(docs, frozen.back),
    held: phase(
      docs.filter((d) => holdout.includes(d.id)),
      frozen.first,
    ),
  };
}
// Freeze the earliest independent pair. Further meetings may point at
// either founder but may never supply the sole link to a later meeting.
export function forecastGrowth(
  links: Formation[],
  label: (meeting: string) => string | undefined,
  created: (scope: string) => string | undefined,
) {
  const proposals = links.length ? growProjects(links[0].workspace, links) : [];
  const seeds = proposals.map((p) => p.seed);
  const next = proposals.flatMap((p) => p.continuations.map((link) => ({ seed: p.seed, link })));
  const project = (s: Formation) => (label(s.meeting) === label(s.prior) ? label(s.meeting) : undefined);
  const stable = seeds.filter((s) => project(s));
  const result = {
    seeds: seeds.length,
    repeatedNames: proposals.filter((p) => p.name).length,
    consistent: stable.length,
    mixed: seeds.filter((s) => label(s.meeting) && label(s.prior) && !project(s)).length,
    early: stable.filter((s) => s.when < (created(project(s)!) ?? '')).length,
    continued: next.length,
    same: 0,
    conflict: 0,
    unknown: 0,
    mixedSeed: 0,
    earlySame: 0,
  };
  for (const { seed, link } of next) {
    const p = project(seed),
      q = label(link.meeting);
    if (!p && label(seed.meeting) && label(seed.prior)) result.mixedSeed++;
    else if (!p || !q) result.unknown++;
    else if (p !== q) result.conflict++;
    else {
      result.same++;
      if (link.when < (created(p) ?? '')) result.earlySame++;
    }
  }
  return result;
}
