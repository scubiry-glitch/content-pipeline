import {
  evolutionFamilies,
  evolutionGraph,
  type EvolutionInput,
  type EvolutionPath,
} from './evolutionGraph.js';

// A fork is a structural clue. Exclude near-linear paths where a later child is
// already downstream of another child. Don't assign either branch a project.
export function storyLogic(input: EvolutionInput) {
  const families = evolutionFamilies(input.docs.filter((d) => d.workspace === input.workspace));
  const paths = evolutionGraph(input, false);
  const direct = paths.filter((p) => p.ids.length === 1);
  const basis = direct.filter((p) => p.relations[0] === 'based_on');
  const replacements = direct.filter((p) => p.relations[0] === 'supersedes');
  const sequence = new Map<string, Set<string>>();
  for (const p of direct) {
    if (!['based_on', 'supersedes', 'reaffirms', 'same_as'].includes(p.relations[0])) continue;
    const parents = sequence.get(p.start) ?? new Set<string>();
    parents.add(p.end);
    sequence.set(p.start, parents);
  }
  function follows(a: string, b: string) {
    const pending = [a],
      seen = new Set<string>();
    for (const key of pending) {
      if (key === b) return true;
      if (seen.has(key)) continue;
      seen.add(key);
      pending.push(...(sequence.get(key) ?? []));
    }
    return false;
  }
  const independent = (a: string, b: string) => !follows(a, b) && !follows(b, a);
  function junctions(fork: boolean) {
    const center = fork ? 'end' : 'start',
      leaf = fork ? 'start' : 'end',
      side = fork ? 'meeting' : 'prior';
    const groups = new Map<string, EvolutionPath[]>();
    for (const p of basis) groups.set(p[center], [...(groups.get(p[center]) ?? []), p]);
    return [...groups].flatMap(([key, rows]) => {
      const peers = rows.filter((a) =>
        rows.some((b) => families.get(a[side]) !== families.get(b[side]) && independent(a[leaf], b[leaf])),
      );
      const edges = [...new Set(peers.map((p) => p.ids[0]))].sort();
      return edges.length > 1 ? [{ key, edges }] : [];
    });
  }
  const forks = junctions(true),
    joins = junctions(false);
  // Count a direct reunion only for the same two independent children.
  // In a wider fork each child can have a different independent peer.
  const reconverged = forks.filter((fork) => {
    const children = basis.filter((p) => fork.edges.includes(p.ids[0]));
    return joins.some((join) => {
      const parents = new Set(
        basis
          .filter(
            (p) =>
              join.edges.includes(p.ids[0]) && families.get(p.meeting) !== families.get(children[0].prior),
          )
          .map((p) => p.end),
      );
      const peers = children.filter((p) => parents.has(p.start));
      return peers.some((a) =>
        peers.some(
          (b) => families.get(a.meeting) !== families.get(b.meeting) && independent(a.start, b.start),
        ),
      );
    });
  });
  // Follow only explicit development of a decision. A replacement or a
  // reference may explain a change, but cannot complete a branch.
  const pending = forks.filter((f) => !reconverged.includes(f));
  const chain =
    pending.length && joins.length
      ? evolutionGraph({ ...input, edges: input.edges.filter((e) => e.rel === 'based_on') }, false)
      : [];
  const byEdge = new Map(basis.map((p) => [p.ids[0], p]));
  const delayed = pending.flatMap((fork) => {
    const children = basis.filter((p) => fork.edges.includes(p.ids[0]));
    const evidence = new Set<string>();
    for (const join of joins) {
      const arms = chain.flatMap((path) => {
        if (path.start !== join.key || !join.edges.includes(path.ids[0])) return [];
        const child = children.find((c) => c.start === path.end);
        if (!child) return [];
        const steps = [...path.ids.map((id) => byEdge.get(id)!), child];
        const meetings = steps.map((p) => p.meeting);
        const groups = new Set(meetings.map((id) => families.get(id)));
        if (groups.size !== meetings.length || groups.has(families.get(child.prior))) return [];
        return [{ path, child, meetings, first: steps[0].end }];
      });
      for (const a of arms)
        for (const b of arms) {
          if (
            a.path.hops + b.path.hops < 3 ||
            !independent(a.first, b.first) ||
            !independent(a.child.start, b.child.start)
          )
            continue;
          // Apart from the joint decision and the root, no source can testify for both arms.
          if (
            a.meetings
              .slice(1)
              .some((id) => b.meetings.some((other) => families.get(id) === families.get(other)))
          )
            continue;
          for (const id of [...a.meetings, ...b.meetings, a.child.prior]) evidence.add(id);
        }
    }
    return evidence.size ? [{ key: fork.key, meetings: [...evidence].sort() }] : [];
  });
  function contextual(first: string[], second: string) {
    return paths.filter(
      (p) =>
        p.ids.length === 2 && p.hops === 1 && first.includes(p.relations[0]) && p.relations[1] === second,
    );
  }
  return {
    direct,
    basis,
    replacements,
    forks,
    joins,
    reconverged,
    delayed,
    afterDissent: contextual(['based_on', 'reaffirms', 'supersedes'], 'contested_by'),
    assumptions: contextual(['confirms', 'falsifies'], 'underpins'),
    dependency: contextual(['re_raises', 'resolves'], 'blocks'),
    alternatives: contextual(['validates', 'invalidates'], 'rejected_at'),
    execution: contextual(['progresses', 'completes', 'cancels'], 'implements'),
  };
}
