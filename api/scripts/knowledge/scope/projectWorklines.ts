import type { indexDefinitions } from './projectDefinitions.js';
import { projectExamples } from './projectCards.js';

type Index = Awaited<ReturnType<typeof indexDefinitions>>;
type Action = NonNullable<ReturnType<Index['data']['get']>>['actions'][number];
type Row = Index['cards']['rows'][number];
type Match = { row: Row; point: Action; shared: string[]; sameOwner: boolean; similarity: number };
const unique = <T>(xs: T[]) => [...new Set(xs)];
const twoObjects = (terms: string[]) =>
  terms.some((a) => terms.some((b) => !a.includes(b) && !b.includes(a)));
const only = (xs: string[]) => (new Set(xs).size === 1 ? xs[0] : undefined);

// Retrieve concrete work before consulting any project identities. No
// recursive label propagation: every action must independently match the query.
export function projectWorklines(
  index: Index,
  first: boolean,
  history: Parameters<typeof projectExamples>[2] = [],
  held: ReadonlySet<string> = new Set(),
) {
  const { cards, data, similarity } = index;
  const examples = projectExamples(cards, first, history, held);
  const posting = new Map<string, { row: Row; point: Action }[]>();
  for (const row of cards.rows)
    for (const point of data.get(row.id)?.actions ?? []) {
      const entry = { row, point };
      for (const term of point.terms) {
        const values = posting.get(term) ?? [];
        values.push(entry);
        posting.set(term, values);
      }
    }
  function match(q: Row, t: Action) {
    const hits: Match[] = [];
    let alternative = 0;
    for (const { row, point } of unique(t.terms.flatMap((term) => posting.get(term) ?? []))) {
      if (q.family === row.family || (first && row.when >= q.when)) continue;
      const shared = t.terms.filter((w) => point.terms.includes(w));
      const sameOwner = !!t.actor && t.actor === point.actor;
      const score = similarity(t, point);
      if (!twoObjects(shared)) {
        alternative = Math.max(alternative, score);
        continue;
      }
      if (score > 0) hits.push({ row, point, shared, sameOwner, similarity: score });
    }
    // Compare whole actions with work sharing just one term. A candidate line
    // needs the same pair of independent terms across all supporting actions.
    const strongest = hits.sort((a, b) => b.similarity - a.similarity)[0];
    if (!strongest || strongest.similarity <= alternative) return;
    const common = strongest.shared.filter((w) =>
      hits.filter((h) => h.similarity === strongest.similarity).every((h) => h.shared.includes(w)),
    );
    if (!twoObjects(common)) return;
    const support = hits.filter(
      (h) => h.similarity > alternative && twoObjects(h.shared.filter((w) => common.includes(w))),
    );
    const byFamily = new Map<string, Match>();
    for (const h of support) if (!byFamily.has(h.row.family)) byFamily.set(h.row.family, h);
    return { strongest, common, support, independent: [...byFamily.values()] };
  }
  return cards.rows.map((q) => {
    const anchors = new Map(examples(q).map((e) => [e.row.id, e.scope]));
    const actions = data.get(q.id)?.actions ?? [];
    const lines = actions.flatMap((t) => {
      const found = match(q, t);
      if (!found) return [];
      const { support, independent, common } = found;
      const sources = independent.map((h) => ({
        meeting: h.row.id,
        family: h.row.family,
        key: h.point.key,
        statement: h.point.statement,
        sameOwner: h.sameOwner,
        scope: anchors.get(h.row.id),
        anchor: h.row.anchor,
      }));
      const labels = unique(support.flatMap((h) => anchors.get(h.row.id) ?? []));
      const named = unique(support.flatMap((h) => [...h.row.named, ...h.row.explicit]));
      const scope = only(labels);
      const conflict =
        labels.length > 1 ||
        (!!scope &&
          support.some((h) => h.row.blocked.has(scope) || (h.row.anchor && h.row.anchor !== scope)));
      const allowed =
        scope && !conflict && !q.blocked.has(scope) && named.every((n) => n === scope) ? scope : undefined;
      const votes = sources.filter((s) => s.scope === allowed && !!allowed);
      const repeated =
        votes.length >= 2 &&
        twoObjects(
          common.filter((w) =>
            votes.every((v) =>
              support.some((h) => h.row.id === v.meeting && h.point.key === v.key && h.shared.includes(w)),
            ),
          ),
        );
      const owner = repeated && votes.filter((v) => v.sameOwner).length >= 2;
      return [
        {
          key: t.key,
          statement: t.statement,
          sources,
          scope: allowed,
          proposed: scope,
          conflict,
          owner,
          repeated,
          terms: common,
        },
      ];
    });
    const proposed = only(lines.flatMap((l) => l.proposed ?? []));
    const aligned = lines.filter((l) => l.scope === proposed && !!proposed);
    const selected =
      proposed &&
      aligned.length &&
      !lines.some((l) => l.conflict) &&
      [...q.named, ...q.explicit].every((n) => n === proposed)
        ? proposed
        : undefined;
    const repeated = aligned.filter((l) => l.repeated);
    const independent = repeated.some((l) =>
      repeated.some(
        (r) => l.statement !== r.statement && l.key !== r.key && !l.terms.some((t) => r.terms.includes(t)),
      ),
    );
    const accepted =
      selected &&
      repeated.length &&
      (q.named.includes(selected) || independent || repeated.some((l) => l.owner))
        ? selected
        : undefined;
    const witnessed =
      selected &&
      q.anchor === selected &&
      aligned.some((l) => l.sources.some((s) => s.scope === selected && s.anchor === selected))
        ? selected
        : undefined;
    return {
      meeting: q.id,
      named: q.named,
      actions: actions.length,
      lines,
      proposed,
      selected,
      accepted,
      witnessed,
    };
  });
}
