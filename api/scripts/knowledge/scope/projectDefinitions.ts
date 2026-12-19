import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { projectExamples } from './projectCards.js';
import { stageStatements } from './attribution.js';
import { workTerms } from '../../../src/modules/meeting-notes/scope/workProfiles.js';

type Cards = Parameters<typeof projectExamples>[0];
type Input = BusinessMeeting & { workspace: string };
type Encoder = (texts: string[]) => Promise<number[][][]>;
type Point = {
  meeting: string;
  key: string;
  statement: number;
  text: string;
  actor?: string;
  terms: string[];
  slot: number;
};
type Example = { scope: string; id: string; goal: Point[]; delivery: Point[]; actions: Point[] };
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const reject = /不属于|不涉及|不再负责|移交给|已取消|未入选|仅提及|例如|举例|备选|尚未决定/;

// Extractive descriptions. A fact needs a concrete object in a statement from
// the same meeting. Mask catalog labels and keep actor IDs out of the local encoder.
export async function indexDefinitions(
  ws: string,
  cards: Cards,
  docs: Input[],
  catalog: BusinessScope[],
  encode: Encoder,
  includeAllActions = false,
) {
  if (!ws || cards.workspace !== ws) throw Error('project workspace mismatch');
  const eligible = new Set(cards.rows.map((r) => r.id));
  const names = [...new Set(catalog.flatMap((s) => [s.name, ...(s.aliases ?? [])]).map(norm))]
    .filter((n) => n.length >= 2)
    .sort((a, b) => b.length - a.length);
  const strip = (s: string) =>
    names
      .reduce((v, n) => v.replaceAll(n, ' '), norm(s))
      .replace(/\s+/g, ' ')
      .trim();
  const texts: string[] = [];
  const data = new Map<string, Omit<Example, 'scope'>>();
  for (const d of docs) {
    if (d.workspace !== ws || !eligible.has(d.id)) continue;
    const body = stageStatements(d).map(strip);
    const all = body.join('。');
    function extract(rows: { key: string; value: string; actor?: string }[], limit: number) {
      const seen = new Set<string>();
      const points = rows.flatMap((r) => {
        const text = strip(r.value);
        if (!r.key || text.length < 4 || seen.has(text) || reject.test(text)) return [];
        seen.add(text);
        const terms = workTerms(text, '_', all);
        if (!terms.length) return [];
        let statement = -1;
        let grounded: string[] = [];
        for (const [i, t] of body.entries()) {
          if (reject.test(t)) continue;
          const shared = terms.filter((w) => t.includes(w));
          if (shared.length > grounded.length) {
            grounded = shared;
            statement = i;
          }
        }
        if (!grounded.length || (grounded.length === 1 && grounded[0].length < 3)) return [];
        return [{ meeting: d.id, key: r.key, actor: r.actor, text, statement, terms: grounded }];
      });
      return points
        .sort(
          (a, b) =>
            Number(!!b.actor) - Number(!!a.actor) ||
            b.terms.length - a.terms.length ||
            a.key.localeCompare(b.key),
        )
        .slice(0, limit)
        .map((p) => ({ ...p, slot: texts.push(p.text) - 1 }));
    }
    const goal = extract(
      d.goals.map((value, i) => ({ key: 'objective:' + i, value })),
      2,
    );
    const actions = extract(
      d.nodes.flatMap((n) =>
        n.sourceText && ['mn.decision', 'mn.commitment'].includes(n.kind)
          ? [{ key: n.key, value: n.sourceText, actor: n.kind === 'mn.commitment' ? n.actor : undefined }]
          : [],
      ),
      includeAllActions ? d.nodes.length : 3,
    );
    data.set(d.id, { id: d.id, goal, delivery: actions.slice(0, 3), actions });
  }
  const vectors = texts.length ? await encode(texts) : [];
  if (vectors.length !== texts.length) throw Error('definition input mismatch');
  const scores = new Map<number, number>();
  function similarity(a: Point, b: Point) {
    const lo = Math.min(a.slot, b.slot),
      hi = Math.max(a.slot, b.slot);
    const key = lo * texts.length + hi;
    const known = scores.get(key);
    if (known !== undefined) return known;
    const x = vectors[lo]?.[0],
      y = vectors[hi]?.[0];
    if (!x?.length || x.length !== y?.length) return 0;
    let score = 0;
    for (let i = 0; i < x.length; i++) score += x[i] * y[i];
    if (!Number.isFinite(score)) return 0;
    scores.set(key, score);
    return score;
  }
  return { cards, data, similarity };
}
type Index = Awaited<ReturnType<typeof indexDefinitions>>;
type Kind = 'goal' | 'delivery';
const ref = (t: Point) => ({ meeting: t.meeting, key: t.key, statement: t.statement });

export function defineProjects(
  index: Index,
  first: boolean,
  history: Parameters<typeof projectExamples>[2] = [],
  held: ReadonlySet<string> = new Set(),
) {
  const { cards, data, similarity } = index;
  const examples = projectExamples(cards, first, history, held);
  return cards.rows.map((query) => {
    const sources = examples(query).flatMap((e) => {
      const row = data.get(e.row.id);
      return row ? [{ ...row, scope: e.scope }] : [];
    });
    // A definition requires the same two meetings to support its goal and
    // deliverable. The nearest other project is an explicit counterexample.
    function contrast(kind: Kind) {
      const points = sources.flatMap((r) => r[kind].map((p) => ({ scope: r.scope, p })));
      const negatives = new Map<Point, { scope: string; p: Point; score: number }>();
      for (const x of points) {
        for (const y of points) {
          if (y.scope === x.scope) continue;
          const score = similarity(x.p, y.p);
          if (score > (negatives.get(x.p)?.score ?? -Infinity)) negatives.set(x.p, { ...y, score });
        }
      }
      return (a: Example, b: Example) => {
        const pairs = a[kind].flatMap((x) =>
          b[kind].flatMap((y) => {
            const nx = negatives.get(x),
              ny = negatives.get(y);
            if (!nx || !ny) return [];
            const counter = nx.score >= ny.score ? nx : ny;
            const score = similarity(x, y),
              margin = score - Math.max(0, counter.score);
            if (margin <= 0) return [];
            return [
              {
                text: x.text,
                actor: x.actor && x.actor === y.actor ? x.actor : undefined,
                margin,
                score,
                sources: [ref(x), ref(y)],
                points: [x, y],
                counterexample: { scope: counter.scope, ...ref(counter.p) },
              },
            ];
          }),
        );
        return pairs.sort((a, b) => b.margin - a.margin)[0];
      };
    }
    const goalPair = contrast('goal'),
      deliveryPair = contrast('delivery');
    const definitions = [...new Set(sources.map((r) => r.scope))].flatMap((scope) => {
      const members = sources.filter((s) => s.scope === scope);
      const pairs = members.flatMap((a, i) =>
        members.slice(i + 1).flatMap((b) => {
          const goal = goalPair(a, b);
          if (!goal) return [];
          const delivery = deliveryPair(a, b);
          return delivery
            ? [{ scope, goal, delivery, strength: Math.min(goal.margin, delivery.margin) }]
            : [];
        }),
      );
      return pairs.sort((a, b) => b.strength - a.strength).slice(0, 1);
    });
    const target = data.get(query.id);
    const compare = (kind: Kind, def: (typeof definitions)[number]) => {
      const rivals = sources.filter((s) => s.scope !== def.scope).flatMap((s) => s[kind]);
      return (target?.[kind] ?? [])
        .map((t) => {
          const same = def[kind].points.map((s) => similarity(t, s));
          const score = Math.min(...same);
          const other = rivals.reduce((m, s) => Math.max(m, similarity(t, s)), 0);
          const object = def[kind].points.every((s) => s.terms.some((w) => t.terms.includes(w)));
          return { t, object, score, margin: score - other };
        })
        .sort((a, b) => b.margin - a.margin)[0];
    };
    const choices = definitions
      .flatMap((def) => {
        if (query.blocked.has(def.scope)) return [];
        const goal = compare('goal', def),
          delivery = compare('delivery', def);
        if (!goal || !delivery) return [];
        const together = goal.margin > 0 && delivery.margin > 0;
        const owner = !!def.delivery.actor && def.delivery.actor === delivery.t.actor;
        const score = (goal.score + delivery.score) / 2;
        return [{ def, goal, delivery, together, owner, score }];
      })
      .sort((a, b) => b.score - a.score);
    const best = choices[0];
    const proposed = choices.length >= 2 && best.score > choices[1].score ? best.def.scope : undefined;
    const consistent = choices.filter((c) => c.together);
    const winner = consistent.length === 1 ? consistent[0] : undefined;
    const selected = winner?.def.scope;
    const supported =
      winner &&
      query.named.every((id) => id === selected) &&
      query.explicit.every((id) => id === selected) &&
      winner.delivery.object &&
      (query.named.includes(winner.def.scope) ||
        (winner.owner &&
          winner.goal.object &&
          !sources.some(
            (s) => s.scope !== selected && s.delivery.some((p) => p.actor === winner.delivery.t.actor),
          )));
    return {
      meeting: query.id,
      named: query.named,
      definitions,
      proposed,
      selected,
      accepted: supported ? selected : undefined,
      evidence: supported ? [ref(winner.goal.t), ref(winner.delivery.t)] : [],
    };
  });
}
