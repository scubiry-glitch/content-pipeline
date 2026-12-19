import type { BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import type { indexDefinitions } from '../../../scripts/knowledge/scope/projectDefinitions.js';

type Index = Awaited<ReturnType<typeof indexDefinitions>>;
type Row = Index['cards']['rows'][number];
type Scope = BusinessScope & { createdAt?: string };
type Source = { row: Row; scope: string };
export type Review = { workspace: string; meeting: string; scope: string; accepted: boolean; at: string };
type Mode = 'cold' | 'arrival' | 'assisted' | 'verified';
export type Boundary = {
  meeting: string;
  named: string[];
  available: string[];
  repeated: string[];
  support: string[];
  ranked?: string;
  nearest?: string;
  agreed?: string;
  accepted?: string;
  counter?: string;
  rejected?: string;
  evidence: {
    current: string;
    source: string;
    meeting: string;
    owner: boolean;
    statement: number;
    priorStatement: number;
  }[];
};

function dot(a: number[], b: number[]) {
  if (!a.length || a.length !== b.length) return 0;
  let score = 0;
  for (let i = 0; i < a.length; i++) score += a[i] * b[i];
  return Number.isFinite(score) ? score : 0;
}

// Solve (K + I) w = similarity(query, training) by Cholesky factorization.
// Each training family has one row. Summing its influence by project is
// multi-output kernel ridge regression against exclusive project labels.
function influences(examples: Source[], q: Row, kernel: (a: Row, b: Row) => number) {
  const n = examples.length;
  const l = Array.from({ length: n }, () => new Float64Array(n));
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = examples[i].row;
    for (let j = 0; j <= i; j++) {
      let value = kernel(a, examples[j].row) + (i === j ? 1 : 0);
      for (let k = 0; k < j; k++) value -= l[i][k] * l[j][k];
      l[i][j] = i === j ? Math.sqrt(value) : value / l[j][j];
    }
    let value = kernel(q, a);
    for (let j = 0; j < i; j++) value -= w[j] * l[i][j];
    w[i] = value / l[i][i];
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let j = i + 1; j < n; j++) w[i] -= w[j] * l[j][i];
    w[i] /= l[i][i];
  }
  return w;
}
const unique = <T>(xs: T[]) => [...new Set(xs)];
type Terms = Set<string>;
function overlap(a: Terms, b: Terms) {
  if (!a.size || !b.size) return 0;
  let count = 0;
  for (const t of a) if (b.has(t)) count++;
  return count / Math.sqrt(a.size * b.size);
}

export function boundaryModel(
  ws: string,
  index: Index,
  catalog: Scope[],
  feedback: Review[],
  deny: ReadonlySet<string>,
) {
  const { cards, data } = index;
  if (!ws || cards.workspace !== ws) throw Error('boundary workspace mismatch');
  const identities = new Set(cards.projects.map((p) => p.id));
  const projects = new Map(
    catalog
      .filter((s) => s.status === 'active' && s.kind === 'project' && identities.has(s.id))
      .map((s) => [s.id, s]),
  );
  const byId = new Map(cards.rows.map((r) => [r.id, r]));
  const reviews = new Map<string, Review[]>();
  for (const r of feedback) {
    if (r.workspace !== ws || !r.at || !projects.has(r.scope) || !byId.has(r.meeting)) continue;
    const group = reviews.get(r.meeting) ?? [];
    group.push(r);
    reviews.set(r.meeting, group);
  }
  const keys = new Map(cards.rows.map((r, i) => [r.id, i]));
  const terms = new Map(
    cards.rows.map((r) => {
      const actions = data.get(r.id)?.actions ?? [];
      const work = new Set(actions.flatMap((a) => a.terms));
      const roles = new Set(
        actions.flatMap((a) => (a.actor ? a.terms.map((t) => JSON.stringify([a.actor, t])) : [])),
      );
      return [r.id, { work, roles }];
    }),
  );
  const cache = new Map<number, number>();
  const kernel = (a: Row, b: Row) => {
    const i = keys.get(a.id)!,
      j = keys.get(b.id)!;
    const key = Math.min(i, j) * cards.rows.length + Math.max(i, j);
    const known = cache.get(key);
    if (known !== undefined) return known;
    const x = terms.get(a.id)!,
      y = terms.get(b.id)!;
    const value =
      a.views.reduce((s, v, k) => s + dot(v, b.views[k]), 0) +
      overlap(x.work, y.work) +
      overlap(x.roles, y.roles);
    cache.set(key, value);
    return value;
  };
  return (meeting: string, mode: Mode, held: ReadonlySet<string> = new Set()): Boundary => {
    const q = byId.get(meeting);
    const out: Boundary = {
      meeting,
      named: q?.named ?? [],
      available: [],
      repeated: [],
      support: [],
      evidence: [],
    };
    if (!q) return out;
    const first = mode === 'arrival' || mode === 'verified';
    const hidden = new Set([...held].map((id) => byId.get(id)?.family));
    const eligible = (id: string) => {
      const p = projects.get(id);
      return !!p && (!first || (!!p.createdAt && p.createdAt < q.when));
    };
    const families = new Map<string, { sources: Source[]; rejected: Map<string, Row> }>();
    for (const r of cards.rows) {
      if (r.family === q.family || (first && r.when >= q.when)) continue;
      const events =
        mode === 'cold' || hidden.has(r.family)
          ? []
          : (reviews.get(r.id) ?? []).filter((e) => eligible(e.scope) && (!first || e.at < q.when));
      const labels = events.filter((e) => e.accepted).map((e) => e.scope);
      if ((mode === 'cold' || mode === 'arrival') && r.anchor && eligible(r.anchor)) labels.push(r.anchor);
      const family = families.get(r.family) ?? { sources: [], rejected: new Map<string, Row>() };
      for (const e of events) if (!e.accepted) family.rejected.set(e.scope, r);
      for (const scope of unique(labels)) {
        if (!r.blocked.has(scope) && !deny.has(r.id + ':' + scope)) family.sources.push({ row: r, scope });
      }
      families.set(r.family, family);
    }
    const sources = [...families.values()].flatMap((g) => {
      const one = g.sources[0];
      if (!one || g.rejected.has(one.scope) || !g.sources.every((s) => s.scope === one.scope)) return [];
      return [one];
    });
    out.available = unique(sources.map((s) => s.scope));
    out.repeated = out.available.filter((id) => sources.filter((s) => s.scope === id).length > 1);
    if (out.available.length < 2) return out;
    const weights = influences(sources, q, kernel);
    const scores = new Map<string, number>();
    sources.forEach((s, i) => scores.set(s.scope, (scores.get(s.scope) ?? 0) + weights[i]));
    const [best, next] = [...scores].sort((a, b) => b[1] - a[1]);
    if (!best || !next || !(best[1] > Math.max(0, next[1]) + 1e-9)) return out;
    const id = best[0];
    if (q.blocked.has(id) || deny.has(q.id + ':' + id)) return out;
    out.ranked = id;
    const ordered = sources.map((s) => ({ ...s, score: kernel(q, s.row) })).sort((a, b) => b.score - a.score);
    const rival = ordered.find((s) => s.scope !== id)!;
    out.counter = rival.row.id;
    const closest = ordered[0];
    if (
      closest.score > 0 &&
      ordered.every((s) => s.scope === closest.scope || s.score + 1e-9 < closest.score) &&
      !q.blocked.has(closest.scope) &&
      !deny.has(q.id + ':' + closest.scope)
    )
      out.nearest = closest.scope;
    const rejected = [...families.values()]
      .flatMap((g) => g.rejected.get(id) ?? [])
      .map((row) => ({ row, score: kernel(q, row) }))
      .sort((a, b) => b.score - a.score)[0];
    out.rejected = rejected?.row.id;
    const limit = Math.max(0, rival.score, rejected?.score ?? 0);
    const supporters = ordered.filter((s) => s.scope === id && s.score > limit + 1e-9);
    out.support = supporters.map((s) => s.row.id);
    if (out.nearest !== id || supporters.length < 2) return out;
    out.agreed = id;
    for (const { row } of supporters) {
      for (const a of data.get(q.id)?.actions ?? [])
        for (const b of data.get(row.id)?.actions ?? []) {
          const owner = !!a.actor && a.actor === b.actor;
          const shared = a.terms.filter((t) => b.terms.includes(t));
          if (
            !shared.length ||
            (!owner && !shared.some((x) => shared.some((y) => !x.includes(y) && !y.includes(x))))
          )
            continue;
          out.evidence.push({
            current: a.key,
            source: b.key,
            meeting: row.id,
            owner,
            statement: a.statement,
            priorStatement: b.statement,
          });
        }
    }
    const supported = out.evidence.some(
      (p) =>
        p.owner ||
        out.evidence.some(
          (t) => t.meeting !== p.meeting && t.current !== p.current && t.statement !== p.statement,
        ),
    );
    if (supported && q.explicit.every((x) => x === id)) out.accepted = id;
    return out;
  };
}
