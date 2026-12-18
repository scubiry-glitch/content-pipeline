import { evolutionGraph, type EvolutionInput } from '../../src/modules/meeting-notes/scope/evolutionGraph.js';
import type { RelationVersion } from '../../src/modules/meeting-notes/runs/staged/relationVersion.js';

const direct = new Set(['progresses', 'completes', 'cancels', 'based_on', 'reaffirms', 'supersedes']);

// A direct proof belongs to the later meeting's first successful analysis.
// Never backdate the node globally or use a proof to open a multi-hop path.
export function inspect(input: EvolutionInput, versions: RelationVersion[], relations = direct) {
  const first = new Set(
    evolutionGraph(input, true)
      .filter((p) => p.ids.length === 1)
      .map((p) => p.ids[0]),
  );
  const edges = new Map(input.edges.filter((e) => e.workspace === input.workspace).map((e) => [e.id, e]));
  const docs = new Map(input.docs.filter((d) => d.workspace === input.workspace).map((d) => [d.id, d]));
  const rows = new Map<string, RelationVersion[]>();
  for (const v of versions)
    if (v.workspace === input.workspace) rows.set(v.id, [...(rows.get(v.id) ?? []), v]);
  return evolutionGraph(input, false)
    .filter((p) => p.ids.length === 1 && relations.has(p.relations[0]))
    .map((path) => {
      const edge = edges.get(path.ids[0])!;
      const matches = rows.get(edge.id) ?? [];
      const row = matches.length === 1 ? matches[0] : undefined;
      const v =
        row &&
        row.meeting === path.meeting &&
        row.prior === path.prior &&
        row.from === path.start &&
        row.to === path.end &&
        row.rel === edge.rel
          ? row
          : undefined;
      const at = input.runs.get(path.meeting);
      const known = (s?: string) => !!(s && at && s <= at);
      const source = known(docs.get(path.meeting)?.when) && known(docs.get(path.prior)?.when);
      const created = source && known(v?.created) && known(v?.sourceCreated) && known(v?.targetCreated);
      const sameRun = !!v && !!at && v.sameRun && v.firstAt === at;
      const proof = created && sameRun && !!v?.stored && !!v.matched;
      const visible = first.has(edge.id);
      return {
        path,
        meeting: path.meeting,
        prior: path.prior,
        first: visible,
        back: true,
        proof,
        verified: visible || proof,
        recovered: !visible && proof,
        recorded: !!v,
        assigned: !!v?.assigned,
        hasRun: !!at,
        source,
        edgeCreated: source && known(v?.created),
        created,
        edgeCurrent: created && known(edge.at),
        sameRun: created && sameRun,
        captured: created && sameRun && !!v?.stored,
      };
    });
}

export function directHistory(input: EvolutionInput, versions: RelationVersion[]) {
  const rows = inspect(input, versions);
  return { first: rows.filter((r) => r.verified).map((r) => r.path), back: rows.map((r) => r.path) };
}
