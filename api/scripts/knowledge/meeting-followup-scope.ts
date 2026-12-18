import { directHistory } from './meeting-direct-history.js';
import type { RelationVersion } from '../../src/modules/meeting-notes/runs/staged/relationVersion.js';
import type { EvolutionInput, EvolutionPath } from '../../src/modules/meeting-notes/scope/evolutionGraph.js';
import { normalizeQuoteText } from '../../src/modules/meeting-notes/runs/staged/stage4.js';
import type { GapEvidence } from './meeting-project-gaps.js';
import type { freezeStack } from './meeting-stack.js';

type Grade = Parameters<typeof freezeStack>[0];
type Frozen = ReturnType<typeof freezeStack>;
export type FollowupEvidence = Pick<EvolutionInput, 'nodes' | 'edges'> & {
  versions?: RelationVersion[];
  days: ReadonlyMap<string, string>;
};
const arms = ['direct', 'same', 'other'] as const;
const choices = () => ({ competing: 0, veto: 0, hit: 0, different: 0, unknown: 0 });
const counts = () => ({
  targets: 0,
  project: choices(),
  client: choices(),
  sharedProject: 0,
  differentProject: 0,
  unknownProject: 0,
});

// Compare later reports addressing the same old item to reports on a
// different item of the same type in that original meeting. No transitive
// inheritance. The origin and each report must be independent first uploads.
export function prepareFollowups(
  workspace: string,
  ids: ReadonlySet<string>,
  evidence: GapEvidence,
  initial: Frozen,
  final: Frozen,
) {
  const graph = evidence.evolution;
  if (!graph) return;
  const docs = [...initial.docs.values()]
    .filter((d) => ids.has(d.id))
    .map((d) => ({
      ...d,
      day: graph.days.get(d.id) ?? '',
      text: evidence.texts.get(d.id)?.text ?? '',
    }));
  const runs = new Map<string, string>();
  for (const d of docs) {
    const selected = evidence.runs.filter((r) => r.workspace === workspace && r.meeting === d.id && r.first);
    if (selected.length === 1 && selected[0].at && selected[0].at >= d.when && selected[0].runId)
      runs.set(d.id, selected[0].at);
  }
  const quotes = new Map(
    graph.edges.filter((e) => e.workspace === workspace).map((e) => [e.id, normalizeQuoteText(e.quote)]),
  );
  const paths = directHistory({ ...graph, docs, workspace, runs }, graph.versions ?? []);
  return {
    first: compare(docs, paths.first, quotes, initial, runs),
    back: compare(docs, paths.back, quotes, final),
  };
}

function compare(
  docs: EvolutionInput['docs'],
  paths: EvolutionPath[],
  quotes: Map<string, string>,
  pass: Frozen,
  runs?: Map<string, string>,
) {
  const items = new Set<string>();
  const pairs = new Set<string>();
  const trials = docs
    .filter((d) => !pass.kept.has(d.id))
    .map((d) => {
      const direct = new Set<string>(),
        same = new Set<string>(),
        other = new Set<string>();
      const overlap = new Set<string>();
      const origins = new Map<string, { same: Set<string>; other: Set<string> }>();
      const known = (id: string) => !runs || (runs.has(id) && runs.get(id)! < d.when);
      for (const p of paths) {
        if (p.meeting !== d.id || !known(p.prior)) continue;
        direct.add(p.prior);
        const key = p.prior + ':' + p.end.split(':')[0];
        const group = origins.get(key) ?? { same: new Set<string>(), other: new Set<string>() };
        origins.set(key, group);
        for (const s of paths) {
          if (
            s.prior !== p.prior ||
            s.meeting === d.id ||
            !known(s.meeting) ||
            p.end.split(':')[0] !== s.end.split(':')[0]
          )
            continue;
          if (p.end === s.end) overlap.add(s.meeting);
          const a = quotes.get(p.ids[0])!,
            b = quotes.get(s.ids[0])!;
          if (a.includes(b) || b.includes(a)) continue;
          const arm = p.end === s.end ? 'same' : 'other';
          if (arm === 'same') {
            items.add(p.end);
            pairs.add(JSON.stringify([d.id, s.meeting].sort()));
          }
          group[arm].add(s.meeting);
          (arm === 'same' ? same : other).add(s.meeting);
        }
      }
      for (const id of overlap) other.delete(id);
      const paired = [...origins.values()].flatMap((g) => {
        const alternatives = [...g.other].filter((id) => other.has(id));
        return g.same.size && alternatives.length ? [{ same: [...g.same], other: alternatives }] : [];
      });
      return { id: d.id, direct, same, other, paired };
    });
  // Freeze sources before loading any human feedback. A source may have
  // only an automatic prediction. Score it separately from label agreement.
  return (refs: Grade['refs'], deny: Grade['deny']) => {
    const out = {
      origins: {
        decisions: [...items].filter((k) => k.startsWith('mn.decision:')).length,
        commitments: [...items].filter((k) => k.startsWith('mn.commitment:')).length,
        pairs: pairs.size,
      },
      direct: counts(),
      same: counts(),
      other: counts(),
      both: 0,
      paired: { sameOnly: 0, otherOnly: 0, both: 0, neither: 0, unavailable: 0 },
    };
    const projects = (id: string) =>
      refs.filter((r) => r.meetingId === id && r.kind === 'project').map((r) => r.scopeId);
    for (const t of trials) {
      if (t.same.size && t.other.size) out.both++;
      // Require a single comparable origin, with exactly one project
      // across the target and separately within each set of peers.
      if (t.paired.length) {
        const truth = new Set(projects(t.id));
        const same = new Set(t.paired.flatMap((g) => g.same.flatMap(projects)));
        const other = new Set(t.paired.flatMap((g) => g.other.flatMap(projects)));
        const [id] = truth;
        out.paired[
          t.paired.length !== 1 || truth.size !== 1 || same.size !== 1 || other.size !== 1
            ? 'unavailable'
            : same.has(id)
              ? other.has(id)
                ? 'both'
                : 'sameOnly'
              : other.has(id)
                ? 'otherOnly'
                : 'neither'
        ]++;
      }
      for (const arm of arms) {
        const sources = [...t[arm]];
        if (!sources.length) continue;
        const r = out[arm];
        r.targets++;
        const target = projects(t.id);
        const prior = sources.flatMap(projects);
        if (!prior.length || !target.length) r.unknownProject++;
        else if (prior.some((id) => target.includes(id))) r.sharedProject++;
        else r.differentProject++;
        for (const kind of ['project', 'client'] as const) {
          const picks = sources.flatMap((id) =>
            (pass.kept.get(id) ?? [])
              .filter((p) => p.kind === kind && !p.novel)
              .map((p) => ({ source: id, scope: p.id })),
          );
          if (!picks.length) continue;
          const id = picks[0].scope;
          const truth = refs.filter((x) => x.meetingId === t.id && x.kind === kind);
          r[kind][
            picks.some((p) => p.scope !== id)
              ? 'competing'
              : deny.has(t.id + ':' + id) || picks.some((p) => deny.has(p.source + ':' + id))
                ? 'veto'
                : !truth.length
                  ? 'unknown'
                  : truth.some((x) => x.scopeId === id)
                    ? 'hit'
                    : 'different'
          ]++;
        }
      }
    }
    return out;
  };
}
