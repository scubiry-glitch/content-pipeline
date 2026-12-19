import type { projectForest } from './projectForest.js';
import { projectSources } from '../../../scripts/knowledge/scope/projectTimeline.js';

type Input = Parameters<typeof projectForest>;
type Index = Input[1];
type Point = NonNullable<ReturnType<Index['data']['get']>>['actions'][number];
type Result = {
  meeting: string;
  ranked?: string;
  agreed?: string;
  accepted?: string;
  sources: string[];
  actions: string[];
};
const distinct = <T>(items: T[]) => [...new Set(items)];

// Estimate enrichment against other projects, counting one example per
// independent family. Do not learn from prior predictions or reference labels.
export function projectContrast(ws: string, index: Index, catalog: Input[2], deny: Input[3]) {
  if (!ws || index.cards.workspace !== ws) throw Error('contrast workspace mismatch');
  const rows = index.cards.rows;
  const projects = catalog.filter(
    (s) => s.status === 'active' && s.kind === 'project' && index.cards.projects.some((p) => p.id === s.id),
  );
  const terms = (p: Point) => p.terms.filter((t) => !p.terms.some((o) => o !== t && o.includes(t)));
  const features = new Map(
    rows.map((r) => {
      const d = index.data.get(r.id);
      return [r.id, new Set(d ? [...d.goal, ...d.actions].flatMap(terms) : [])];
    }),
  );
  function predict(meeting: string, first: boolean): Result {
    const out: Result = { meeting, sources: [], actions: [] };
    const q = rows.find((r) => r.id === meeting);
    const query = index.data.get(meeting);
    if (!q || !query?.actions.length) return out;
    const available = new Set(
      projects.filter((s) => !first || (s.createdAt && s.createdAt < q.when)).map((s) => s.id),
    );
    const trusted = projectSources(rows, q, first, deny);
    const sources = new Map<string, { id: string; scope: string; words: Set<string> }>();
    for (const r of rows) {
      const scope = trusted.get(r.id);
      if (!scope || !available.has(scope) || sources.has(r.family)) continue;
      const words = features.get(r.id)!;
      if (words.size) sources.set(r.family, { id: r.id, scope, words });
    }
    const all = [...sources.values()];
    const profiles = distinct(all.map((x) => x.scope)).map((scope) => {
      const pos = all.filter((s) => s.scope === scope);
      const other = all.filter((s) => s.scope !== scope);
      const weights = new Map<string, number>();
      if (pos.length >= 2 && other.length >= 2) {
        for (const term of features.get(meeting)!) {
          const yes = pos.filter((s) => s.words.has(term)).length;
          const no = other.filter((s) => s.words.has(term)).length;
          // Equal beta(1,1) prior for the two document frequencies.
          const ratio = (yes + 1) / (pos.length + 2) / ((no + 1) / (other.length + 2));
          if (yes >= 2 && ratio >= 2) weights.set(term, Math.log2(ratio));
        }
      }
      function evidence(points: Point[]) {
        return points
          .map((p) => {
            const words = terms(p).filter((t) => weights.has(t));
            return { p, words, score: Math.max(0, ...words.map((t) => weights.get(t)!)) };
          })
          .filter((t) => t.score > 0)
          .sort((a, b) => b.score - a.score);
      }
      const actions = evidence(query.actions);
      const goals = evidence(query.goal);
      const unique = new Map<number, number>();
      for (const a of actions) if (!unique.has(a.p.statement)) unique.set(a.p.statement, a.score);
      const work = [...unique.values()].slice(0, 3).reduce((a, b) => a + b, 0);
      return { scope, pos, actions, goals, work, goal: goals[0]?.score ?? 0 };
    });
    const [best, next] = profiles.sort((a, b) => b.work - a.work);
    if (!best || !best.work || best.work === next?.work) return out;
    const { scope, actions, goals, pos } = best;
    if (q.blocked.has(scope) || deny.has(q.id + ':' + scope)) return out;
    out.ranked = scope;
    if (!best.goal || profiles.some((x) => x !== best && x.goal >= best.goal)) return out;
    out.agreed = scope;
    if (q.explicit.some((id) => id !== scope)) return out;
    for (const g of goals)
      for (const a of actions)
        for (const b of actions) {
          if (new Set([g.p.statement, a.p.statement, b.p.statement]).size !== 3) continue;
          for (const x of a.words)
            for (const y of b.words)
              for (const z of g.words) {
                const keys = [x, y, z];
                if (keys.some((s, i) => keys.some((t, j) => i !== j && s.includes(t)))) continue;
                const support = pos.filter((s) => keys.filter((k) => s.words.has(k)).length >= 2);
                if (support.length < 2 || !keys.every((k) => support.some((s) => s.words.has(k)))) continue;
                out.actions = [a.p.key, b.p.key];
                out.sources = support.map((s) => s.id);
                out.accepted = scope;
                return out;
              }
        }
    return out;
  }
  return { predict };
}
