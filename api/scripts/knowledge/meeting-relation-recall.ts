import {
  passageSimilarity,
  type prepareIntake,
  type IntakeCohort,
} from '../../src/modules/meeting-notes/scope/intakeRetrieval.js';
import type { EvolutionInput, EvolutionPath } from '../../src/modules/meeting-notes/scope/evolutionGraph.js';
import { storyLogic } from '../../src/modules/meeting-notes/scope/storyLogic.js';

// Retrospective diagnostic only. The historical aligner already saw the source
// when selecting the quotation. Never use its choice for first-pass routing.
export async function relationRecall(
  input: IntakeCohort,
  index: Awaited<ReturnType<typeof prepareIntake>>,
  graph: EvolutionInput,
  encode: Parameters<typeof prepareIntake>[1],
) {
  const { workspace } = input;
  if (!workspace || workspace !== index.workspace || workspace !== graph.workspace)
    throw Error('workspace mismatch');
  const docs = new Map(graph.docs.filter((d) => d.workspace === workspace).map((d) => [d.id, d]));
  if (index.rows.some((d) => !docs.has(d.id))) throw Error('missing source document');
  const ids = new Map(index.rows.map((d, i) => [d.id, i]));
  const logic = storyLogic({
    ...graph,
    docs: index.rows.map((d) => ({ ...docs.get(d.id)!, family: d.family })),
  });
  const edges = new Map(graph.edges.filter((e) => e.workspace === workspace).map((e) => [e.id, e]));
  if (edges.size !== graph.edges.filter((e) => e.workspace === workspace).length)
    throw Error('ambiguous evidence');
  const all = logic.direct.filter((p) => p.relations[0] !== 'reuses');
  const quotes = [...new Set(all.map((p) => edges.get(p.ids[0])!.quote))];
  const vectors = quotes.length ? await encode(quotes) : [];
  if (vectors.length !== quotes.length) throw Error('incomplete relation query');
  const queries = new Map(quotes.map((s, i) => [s, vectors[i]]));
  const scopes = new Set(
    input.catalog
      .filter((s) => s.workspace === workspace && s.kind === 'project' && s.status === 'active')
      .map((s) => s.id),
  );
  const projects = (id: string) => [
    ...new Set(
      input.refs
        .filter((r) => r.meetingId === id && r.kind === 'project' && scopes.has(r.scopeId))
        .map((r) => r.scopeId),
    ),
  ];
  function compare(p: EvolutionPath) {
    const a = projects(p.prior),
      b = projects(p.meeting);
    if (a.length > 1 || b.length > 1) return 'multiple';
    if (
      a.some((id) => input.deny.has(p.prior + ':' + id) || input.deny.has(p.meeting + ':' + id)) ||
      b.some((id) => input.deny.has(p.meeting + ':' + id))
    )
      return 'excluded';
    if (!a.length || !b.length) return 'unknown';
    return a[0] === b[0] ? 'hit' : 'conflict';
  }
  const ranks = new Map(
    all.map((p) => {
      const i = ids.get(p.meeting)!,
        target = index.rows[i];
      const query = queries.get(edges.get(p.ids[0])!.quote)!;
      const day = docs.get(p.meeting)!.day;
      const candidates = index.rows.flatMap((d, j) => {
        const before = docs.get(d.id)?.day;
        if (
          !before ||
          before >= day ||
          !Number.isFinite(Date.parse(before)) ||
          new Date(before).toISOString().slice(0, 10) !== before ||
          target.family === d.family
        )
          return [];
        return [{ family: d.family, body: index.pairs[i][j].body, ...passageSimilarity(query, d) }];
      });
      const expected = index.rows[ids.get(p.prior)!].family;
      function order(field: 'body' | 'quote' | 'passage') {
        const best = new Map<string, number>();
        for (const d of candidates) best.set(d.family, Math.max(d[field], best.get(d.family) ?? 0));
        const ranked = [...best].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
        const groups: string[][] = [];
        for (let i = 0; i < ranked.length && i < 5; ) {
          const start = i;
          while (i < ranked.length && ranked[i][1] >= ranked[start][1] - 1e-9) i++;
          if (i > 5) break;
          groups.push(ranked.slice(start, i).map(([family]) => family));
        }
        return groups;
      }
      const lists = [order('body'), order('quote'), order('passage')];
      const rank = (groups: string[][]) => {
        let n = 0;
        for (const g of groups) {
          n += g.length;
          if (g.includes(expected)) return n;
        }
        return Infinity;
      };
      // Rotate through the three rankings. Tied families must fit as a whole.
      const chosen = new Set<string>();
      const ranks = lists.map(rank);
      for (let i = 0; i < 5; i++)
        for (const list of lists) {
          const g = list[i] ?? [];
          if (new Set([...chosen, ...g]).size > 5) list.length = Math.min(i, list.length);
          else for (const id of g) chosen.add(id);
        }
      return [
        p.ids[0],
        {
          body: ranks[0],
          quote: ranks[1],
          passage: ranks[2],
          combined: chosen.has(expected),
          verdict: compare(p),
        },
      ] as const;
    }),
  );
  function group(paths: EvolutionPath[]) {
    const rows = [...new Set(paths.map((p) => p.ids[0]))].map((id) => ranks.get(id)!);
    function method(key: 'body' | 'quote' | 'passage') {
      const stats = { one: 0, five: 0, hit: 0, conflict: 0, unknown: 0, excluded: 0, multiple: 0 };
      for (const r of rows) {
        if (r[key] <= 5) stats.five++;
        if (r[key] === 1) {
          stats.one++;
          stats[r.verdict]++;
        }
      }
      return stats;
    }
    const combined = {
      five: rows.filter((r) => r.combined).length,
      added: rows.filter((r) => r.combined && r.body > 5).length,
      lost: rows.filter((r) => !r.combined && r.body <= 5).length,
    };
    return {
      n: rows.length,
      body: method('body'),
      quote: method('quote'),
      passage: method('passage'),
      combined,
    };
  }
  const junction = (groups: typeof logic.forks) =>
    group(logic.basis.filter((p) => groups.some((g) => g.edges.includes(p.ids[0]))));
  return {
    all: group(all),
    basis: group(logic.basis),
    forks: junction(logic.forks),
    joins: junction(logic.joins),
    replacements: group(logic.replacements),
    afterDissent: group(logic.afterDissent),
    dependency: group(logic.dependency),
    execution: group(logic.execution),
    assumptions: group(logic.assumptions),
    alternatives: group(logic.alternatives),
  };
}
