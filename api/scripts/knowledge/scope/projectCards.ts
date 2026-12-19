import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { stageStatements } from './attribution.js';
import { meetingFamilies } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { spokenDirectory } from '../../../src/modules/meeting-notes/scope/spokenParties.js';

type Doc = BusinessMeeting & { workspace: string };
type Encoder = (texts: string[]) => Promise<number[][][]>;
type Feedback = {
  meetingId: string;
  scopeId: string;
  boundAt: string;
  confirmed: boolean;
  automatic?: boolean;
};
const norm = (t: string) => t.normalize('NFKC').trim().toLowerCase();
const veto = /不属于|不涉及|不归属|不再参与|改由|移交给|仅提及|未入选|备选|举例|例如|无关/;
const unique = <T>(xs: T[]) => [...new Set(xs)];
function cosine(a: number[], b: number[]) {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return Number.isFinite(dot) ? dot : 0;
}
function center(rows: number[][]) {
  const valid = rows.filter((x) => x.length);
  if (!valid.length) return [];
  const sum = valid[0].map((_, i) => valid.reduce((s, x) => s + x[i], 0));
  const scale = Math.sqrt(cosine(sum, sum));
  return scale ? sum.map((x) => x / scale) : [];
}
function winner<T extends { id: string; score: number }>(rows: T[]) {
  const [best, next] = [...rows].sort((a, b) => b.score - a.score);
  return next && best.score > 0 && best.score > next.score ? best.id : undefined;
}

// Seed identity is determined before masking. No historical labels, forecasts
// or meeting identifiers enter the encoder. Each project must win against
// other projects on the same evidence available at this point in time.
export async function buildProjectCards(
  ws: string,
  input: Doc[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  protectedNames: string[],
  encode: Encoder,
) {
  const docs = input
    .filter((d) => ws && d.workspace === ws && d.when && d.text.trim())
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  const families = meetingFamilies(docs, new Map(docs.filter((d) => d.family).map((d) => [d.id, d.family!])));
  const directory = spokenDirectory(catalog, protectedNames, 'project').parties.filter(
    (p) => p.s.status === 'active',
  );
  const labels = unique(
    catalog.filter((s) => s.kind === 'project').flatMap((s) => [s.name, ...(s.aliases ?? [])].map(norm)),
  )
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  const mask = (t: string) =>
    labels
      .reduce((s, l) => s.replaceAll(l, ' '), norm(t))
      .replace(/\s+/g, ' ')
      .trim();
  const texts: string[] = [];
  const add = (lines: string[]) => {
    const body = unique(lines.map(mask).filter((t) => t.length >= 4)).join('。');
    return body ? texts.push(body) - 1 : -1;
  };
  const definitions = directory.map((p) => ({ id: p.s.id, slot: add([p.s.description ?? '']) }));
  const rows = docs.map((d) => {
    const body = unique(stageStatements(d)),
      goals = d.goals.map(norm);
    const tasks = d.nodes.flatMap((n) =>
      n.key && n.sourceText && ['mn.decision', 'mn.commitment'].includes(n.kind)
        ? [{ key: n.key, value: norm(n.sourceText) }]
        : [],
    );
    const actions = tasks.map((t) => t.value);
    const focus = [norm(d.title), ...goals, ...actions];
    const blocked = new Set<string>(),
      named: string[] = [],
      explicit: string[] = [],
      anchors: string[] = [];
    for (const { s, locate } of directory) {
      if (deny.has(d.id + ':' + s.id) || [...body, ...focus].some((t) => veto.test(t) && locate(t)))
        blocked.add(s.id);
      const mentions = body.filter((t) => locate(t));
      if (mentions.length) named.push(s.id);
      if (focus.some(locate)) explicit.push(s.id);
      if (mentions.length >= 2 && (actions.some(locate) || goals.some(locate) || locate(norm(d.title))))
        anchors.push(s.id);
    }
    const anchor =
      anchors.length === 1 && explicit.length === 1 && !blocked.has(anchors[0]) ? anchors[0] : undefined;
    return {
      id: d.id,
      when: d.when,
      family: families.get(d.id)!,
      named,
      explicit,
      blocked,
      anchor,
      keys: tasks.map((t) => t.key),
      slots: [add(goals), add(actions), add(body)],
    };
  });
  const vectors = texts.length ? await encode(texts) : [];
  if (vectors.length !== texts.length) throw Error('invalid project card vectors');
  const vector = (i: number) => center(vectors[i] ?? []);
  return {
    workspace: ws,
    projects: definitions.map((t) => ({ id: t.id, definition: vector(t.slot) })),
    rows: rows.map((r) => ({ ...r, views: r.slots.map(vector) })),
  };
}
type Cards = Awaited<ReturnType<typeof buildProjectCards>>;
type Row = Cards['rows'][number];
type Example = { row: Row; scope: string };

export function projectExamples(
  cards: Cards,
  first: boolean,
  history: Feedback[] = [],
  held: ReadonlySet<string> = new Set(),
) {
  const { projects, rows } = cards;
  const masked = new Set(rows.filter((d) => held.has(d.id)).map((d) => d.family));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const feedback = new Map<string, Feedback[]>();
  for (const h of first ? history : []) {
    const r = byId.get(h.meetingId);
    if (
      !r ||
      h.automatic ||
      !h.confirmed ||
      !h.boundAt ||
      masked.has(r.family) ||
      r.blocked.has(h.scopeId) ||
      !projects.some((p) => p.id === h.scopeId)
    )
      continue;
    feedback.set(r.id, [...(feedback.get(r.id) ?? []), h]);
  }
  return (q: Row) => {
    const families = new Map<string, Example[]>();
    for (const row of rows) {
      if (row.family === q.family || (first && row.when >= q.when)) continue;
      const labels = unique([
        ...(row.anchor ? [row.anchor] : []),
        ...(feedback.get(row.id) ?? []).filter((h) => h.boundAt < q.when).map((h) => h.scopeId),
      ]);
      for (const scope of labels) {
        const group = families.get(row.family) ?? [];
        group.push({ row, scope });
        families.set(row.family, group);
      }
    }
    // One independent example per meeting, no votes from conflicted versions.
    const sources = [...families.values()].flatMap((g) =>
      g.every((x) => x.scope === g[0].scope) ? [g[0]] : [],
    );
    return sources;
  };
}

export function applyProjectCards(
  cards: Cards,
  first: boolean,
  history: Feedback[] = [],
  held: ReadonlySet<string> = new Set(),
) {
  const { projects, rows } = cards;
  const lookup = projectExamples(cards, first, history, held);
  return rows.map((q) => {
    const sources = lookup(q);
    const comparisons = sources.map((s) => ({
      ...s,
      scores: q.views.map((v, i) => cosine(v, s.row.views[i])),
    }));
    const groups = projects.map(({ id, definition }) => {
      const examples = comparisons.filter((t) => t.scope === id);
      const centroid = q.views.map((v, i) => cosine(v, center(examples.map((t) => t.row.views[i]))));
      const mean = (a: number[]) => a.reduce((s, n) => s + n, 0) / a.length;
      const ordered = examples
        .map((e) => ({ ...e, score: mean(e.scores) }))
        .sort((a, b) => b.score - a.score);
      return {
        id,
        definition: mean(q.views.map((v) => cosine(v, definition))),
        centroid,
        ordered,
        score: mean(centroid),
      };
    });
    const eligible = groups.filter((g) => !q.blocked.has(g.id));
    const described = winner(
      eligible.filter((g) => g.definition > 0).map((g) => ({ id: g.id, score: g.definition })),
    );
    const trained = eligible.filter((g) => g.ordered.length);
    const nearest = winner(trained.map((g) => ({ id: g.id, score: g.ordered[0].score })));
    const profile = winner(trained);
    const views = q.views.map((_, i) => winner(trained.map((g) => ({ id: g.id, score: g.centroid[i] }))));
    const best = groups.find((g) => g.id === profile);
    const consensus =
      best && profile === nearest && views.every((id) => id === profile) ? profile : undefined;
    const rivals = comparisons.filter((t) => t.scope !== profile);
    const proof =
      best?.ordered.filter(
        (t) => rivals.length && t.scores.every((v, i) => v > 0 && rivals.every((r) => v > r.scores[i])),
      ) ?? [];
    const distinct = consensus && proof.length >= 2 ? consensus : undefined;
    const supported =
      distinct &&
      q.explicit.every((id) => id === distinct) &&
      q.named.every((id) => id === distinct) &&
      q.keys.length
        ? distinct
        : undefined;
    return {
      meeting: q.id,
      named: q.named,
      anchor: q.anchor,
      described,
      nearest,
      profile,
      consensus,
      distinct,
      supported,
      available: trained.map((t) => t.id),
      repeated: trained.filter((t) => t.ordered.length >= 2).map((t) => t.id),
      sources: proof.map((t) => t.row.id).sort(),
      keys: q.keys,
    };
  });
}

// Post-hoc reference audit only. Find similar meetings before seeing any label.
// Keep the entire tie group at the boundary so a primary key cannot decide a tie.
export function findProjectNeighbors(cards: Cards, first: boolean) {
  return cards.rows.map((q) => {
    const byFamily = new Map<string, Row[]>();
    for (const row of cards.rows) {
      if (row.family === q.family || (first && row.when >= q.when)) continue;
      const group = byFamily.get(row.family) ?? [];
      group.push(row);
      byFamily.set(row.family, group);
    }
    const hits = [...byFamily.values()]
      .flatMap((group) => {
        const best = group
          .map((r) => ({
            id: r.id,
            score: q.views.reduce((sum, v, i) => sum + cosine(v, r.views[i]), 0) / q.views.length,
          }))
          .sort((a, b) => b.score - a.score)[0];
        return best.score > 0 ? [{ ...best, members: group.map((r) => r.id) }] : [];
      })
      .sort((a, b) => b.score - a.score);
    return {
      meeting: q.id,
      named: q.named,
      hits: hits.filter((h) => h.score >= (hits[4]?.score ?? 0)),
      available: [...byFamily.values()].map((g) => g.map((r) => r.id)),
    };
  });
}
