import type { indexDefinitions } from '../../../scripts/knowledge/scope/projectDefinitions.js';
import { projectWorklines } from '../../../scripts/knowledge/scope/projectWorklines.js';
type Index = Awaited<ReturnType<typeof indexDefinitions>>;
type Pair = { current: string; source: string; here: number; there: number; terms: string[] };
type Seed = { meeting: string; goal: string; priorGoal: string; pairs: Pair[] };

// No project labels are required. Workline retrieval is used only for the
// statement-level correspondence, never for its proposed project or votes.
export function projectSeeds(index: Index, first: boolean) {
  const { cards, data, similarity } = index;
  const matches = projectWorklines(index, first);
  const lines = new Map(matches.map((r) => [r.meeting, r.lines]));
  return cards.rows.map((q) => {
    const current = data.get(q.id)?.goal ?? [];
    const groups = new Map<string, Pair[]>();
    for (const line of lines.get(q.id) ?? [])
      for (const s of line.sources) {
        const pairs = groups.get(s.meeting) ?? [];
        pairs.push({
          current: line.key,
          source: s.key,
          here: line.statement,
          there: s.statement,
          terms: line.terms,
        });
        groups.set(s.meeting, pairs);
      }
    // Compare against alternative goals, even for meetings that share no
    // deliverables. A common action cannot dictate the goal comparison.
    const ranked = cards.rows
      .flatMap((r) => {
        if (r.family === q.family || (first && r.when >= q.when)) return [];
        const prior = data.get(r.id)?.goal ?? [];
        const best = current
          .flatMap((a) => prior.map((b) => ({ a, b, score: similarity(a, b) })))
          .sort((a, b) => b.score - a.score)[0];
        return best ? [{ ...best, r }] : [];
      })
      .sort((a, b) => b.score - a.score);
    const top = ranked[0];
    const rivals = top ? ranked.filter((x) => x.r.family !== top.r.family) : [];
    let paired: Seed | undefined, seed: Seed | undefined;
    if (top && rivals.length && top.score > 0 && top.score > rivals[0].score) {
      const pairs = (groups.get(top.r.id) ?? []).filter(
        (p) => p.here !== top.a.statement && p.there !== top.b.statement,
      );
      if (pairs.length) paired = { meeting: top.r.id, goal: top.a.key, priorGoal: top.b.key, pairs };
      if (
        paired &&
        pairs.some((x) =>
          pairs.some(
            (y) =>
              x.current !== y.current &&
              x.source !== y.source &&
              x.here !== y.here &&
              x.there !== y.there &&
              !x.terms.some((t) => y.terms.includes(t)),
          ),
        )
      )
        seed = paired;
    }
    return { meeting: q.id, when: q.when, paired, seed };
  });
}
