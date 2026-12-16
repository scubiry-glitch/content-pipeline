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
  function junctions(fork: boolean) {
    const center = fork ? 'end' : 'start',
      leaf = fork ? 'start' : 'end',
      side = fork ? 'meeting' : 'prior';
    const groups = new Map<string, EvolutionPath[]>();
    for (const p of basis) groups.set(p[center], [...(groups.get(p[center]) ?? []), p]);
    return [...groups].flatMap(([key, rows]) => {
      const peers = rows.filter((a) =>
        rows.some(
          (b) =>
            families.get(a[side]) !== families.get(b[side]) &&
            !follows(a[leaf], b[leaf]) &&
            !follows(b[leaf], a[leaf]),
        ),
      );
      const edges = [...new Set(peers.map((p) => p.ids[0]))].sort();
      return edges.length > 1 ? [{ key, edges }] : [];
    });
  }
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
    forks: junctions(true),
    joins: junctions(false),
    afterDissent: contextual(['based_on', 'reaffirms', 'supersedes'], 'contested_by'),
    assumptions: contextual(['confirms', 'falsifies'], 'underpins'),
    dependency: contextual(['re_raises', 'resolves'], 'blocks'),
    alternatives: contextual(['validates', 'invalidates'], 'rejected_at'),
    execution: contextual(['progresses', 'completes', 'cancels'], 'implements'),
  };
}
