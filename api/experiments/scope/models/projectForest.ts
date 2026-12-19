import type { indexDefinitions } from '../../../scripts/knowledge/scope/projectDefinitions.js';
import type { BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { projectSources } from '../../../scripts/knowledge/scope/projectTimeline.js';

type Index = Awaited<ReturnType<typeof indexDefinitions>>;
type Row = Index['cards']['rows'][number];
type Point = NonNullable<ReturnType<Index['data']['get']>>['actions'][number];
type Node = { slot: number; meeting: string; family: string; key: string; statement: number };
type Edge = { a: Node; b: Node; score: number; owner: boolean; object: boolean; goal: boolean };
export type WorkGroup = { nodes: Node[]; edges: Edge[] };
type Identity = { meeting: string; key: string; scope: string };
type Project = BusinessScope & { createdAt?: string };
type Path = {
  current: string;
  source: string;
  meeting: string;
  steps: number;
  scope?: string;
  direct: boolean;
  strong: boolean;
};
export type JointChoice = {
  meeting: string;
  named: string[];
  paths: Path[];
  support: string[];
  groups: number;
  conflict: boolean;
  weak?: string;
  grounded?: string;
  repeated?: string;
  accepted?: string;
};
const distinct = <T>(xs: T[]) => [...new Set(xs)];
const token = (x: Node) => String(x.slot);

// Only masked work evidence enters the graph. Do not use reference bindings,
// existing scope predictions, the title, or the project name to form edges.
function workEdges(index: Index) {
  const { cards, data, similarity } = index;
  const edges: Edge[] = [];
  const postings = new Map<string, Point[]>();
  const family = new Map(cards.rows.map((r) => [r.id, r.family]));
  const ref = (p: Point): Node => ({
    slot: p.slot,
    meeting: p.meeting,
    family: family.get(p.meeting)!,
    key: p.key,
    statement: p.statement,
  });
  for (const row of cards.rows) {
    const current = data.get(row.id);
    if (!current) continue;
    for (const x of current.actions) {
      const peers = distinct(x.terms.flatMap((k) => postings.get(k) ?? []));
      for (const y of peers) {
        if (family.get(y.meeting) === row.family) continue;
        const shared = x.terms.filter((t) => y.terms.includes(t));
        const object = shared.some((s) => shared.some((t) => !s.includes(t) && !t.includes(s)));
        const owner = !!x.actor && x.actor === y.actor;
        const earlier = data.get(y.meeting)!;
        const goals = current.goal.flatMap((g) =>
          earlier.goal.flatMap((h) => {
            if (g.statement === x.statement || h.statement === y.statement) return [];
            return [
              {
                score: similarity(g, h),
                overlap: g.terms.some((t) => h.terms.includes(t) && !shared.includes(t)),
              },
            ];
          }),
        );
        const focus = Math.max(0, ...goals.map((g) => g.score));
        const goal = focus > 0 && goals.some((g) => g.score === focus && g.overlap);
        if (!object && !owner && !goal) continue;
        const action = similarity(x, y);
        if (action <= 0) continue;
        edges.push({ a: ref(y), b: ref(x), score: (2 * action + focus) / 3, owner, goal, object });
      }
      for (const t of x.terms) {
        const group = postings.get(t) ?? [];
        group.push(x);
        postings.set(t, group);
      }
    }
  }
  return edges.sort(
    (a, b) =>
      b.score - a.score || token(a.a).localeCompare(token(b.a)) || token(a.b).localeCompare(token(b.b)),
  );
}

// Reciprocal shortlists are recomputed inside each arrival prefix. Later
// meetings cannot evict a neighbour that was available to an earlier query.
function partition(edges: Edge[], allowed: ReadonlySet<string>) {
  const candidates = edges.filter((e) => allowed.has(e.a.meeting) && allowed.has(e.b.meeting));
  const lists = new Map<string, Map<string, Edge>>();
  for (const e of candidates) {
    for (const [x, y] of [
      [e.a, e.b],
      [e.b, e.a],
    ]) {
      const key = token(x);
      const choices = lists.get(key) ?? new Map<string, Edge>();
      if (choices.size < 3 && !choices.has(y.family)) choices.set(y.family, e);
      lists.set(key, choices);
    }
  }
  const keep = new Map<string, Set<Edge>>();
  for (const [key, choices] of lists) {
    const ranked = [...choices.values()];
    const cutoff = ranked[2]?.score ?? -Infinity;
    keep.set(key, new Set(ranked.filter((e) => e.score > cutoff)));
  }
  // Maximum-weight forest with one node per independent meeting in each tree.
  const owners = new Map<string, WorkGroup>();
  const group = (n: Node): WorkGroup => owners.get(token(n)) ?? { nodes: [n], edges: [] };
  for (const e of candidates) {
    if (!keep.get(token(e.a))?.has(e) || !keep.get(token(e.b))?.has(e)) continue;
    const a = group(e.a),
      b = group(e.b);
    if (a === b || a.nodes.some((s) => b.nodes.some((t) => s.family === t.family))) continue;
    const joined = { nodes: [...a.nodes, ...b.nodes], edges: [...a.edges, ...b.edges, e] };
    for (const node of joined.nodes) owners.set(token(node), joined);
  }
  return distinct([...owners.values()]);
}

export function projectForest(
  ws: string,
  index: Index,
  catalog: Project[],
  deny: ReadonlySet<string>,
  seeds: Identity[],
) {
  if (!ws || index.cards.workspace !== ws) throw Error('forest workspace mismatch');
  const rows = index.cards.rows;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const projects = new Map(
    catalog
      .filter(
        (p) =>
          p.status === 'active' && p.kind === 'project' && index.cards.projects.some((x) => x.id === p.id),
      )
      .map((p) => [p.id, p]),
  );
  const edges = workEdges(index);
  const groups = partition(edges, new Set(byId.keys()));
  const events = new Map<string, Identity[]>();
  for (const s of seeds) {
    const list = events.get(s.meeting) ?? [];
    list.push(s);
    events.set(s.meeting, list);
  }
  function predict(meeting: string, first: boolean): JointChoice {
    const q = byId.get(meeting);
    const result: JointChoice = {
      meeting,
      named: q?.named ?? [],
      paths: [],
      support: [],
      groups: 0,
      conflict: false,
    };
    if (!q) return result;
    const visible = (row: Row) =>
      row.id === meeting || (row.family !== q.family && (!first || row.when < q.when));
    const included = rows.filter(visible);
    const choices =
      first || included.length !== rows.length
        ? partition(edges, new Set(included.map((r) => r.id)))
        : groups;
    const trusted = projectSources(included, q, first, deny);
    const available = (scope: string) => {
      const p = projects.get(scope);
      return !!p && (!first || (!!p.createdAt && p.createdAt < q.when));
    };
    const versions = new Map<string, Row[]>();
    for (const r of included) versions.set(r.family, [...(versions.get(r.family) ?? []), r]);
    const rejects = (node: Node, scope: string) =>
      versions
        .get(node.family)!
        .some(
          (r) =>
            r.blocked.has(scope) ||
            deny.has(r.id + ':' + scope) ||
            r.explicit.some((id) => id !== scope) ||
            (events.get(r.id) ?? []).some((s) => available(s.scope) && s.scope !== scope),
        );
    for (const g of choices) {
      const here = g.nodes.find((n) => n.meeting === meeting);
      if (!here) continue;
      result.groups++;
      const visit = (x: Node, prev: Node | undefined, steps: number, strong: boolean) => {
        if (steps) {
          const identity = distinct(
            (events.get(x.meeting) ?? [])
              .filter((s) => s.key === x.key && available(s.scope))
              .map((s) => s.scope),
          );
          const weak = trusted.get(x.meeting);
          const names = distinct([...identity, ...(weak && available(weak) ? [weak] : [])]);
          if (names.length > 1) result.conflict = true;
          const scope = names[0];
          if (scope && (rejects(x, scope) || rejects(here, scope) || (prev && rejects(prev, scope)))) {
            result.conflict = true;
          }
          result.paths.push({
            current: here.key,
            source: x.key,
            meeting: x.meeting,
            steps,
            scope,
            direct: identity.length === 1,
            strong,
          });
        }
        if (steps === 2) return;
        for (const edge of g.edges) {
          const next = token(edge.a) === token(x) ? edge.b : token(edge.b) === token(x) ? edge.a : undefined;
          if (!next || next.meeting === prev?.meeting) continue;
          visit(
            next,
            x,
            steps + 1,
            strong && Number(edge.owner) + Number(edge.object) + Number(edge.goal) >= 2,
          );
        }
      };
      visit(here, undefined, 0, true);
    }
    const labels = distinct(result.paths.flatMap((p) => p.scope ?? []));
    const scope = labels[0];
    if (labels.length > 1 || (scope && q.explicit.some((id) => id !== scope))) result.conflict = true;
    if (!scope || result.conflict) return result;
    result.weak = scope;
    const matching = result.paths.filter((p) => p.scope === scope);
    if (!matching.some((p) => p.direct)) return result;
    result.grounded = scope;
    const used = new Set<string>();
    const support = matching
      .sort((a, b) => Number(b.direct) - Number(a.direct))
      .filter((p) => {
        const family = byId.get(p.meeting)!.family;
        if (!p.strong || used.has(family)) return false;
        used.add(family);
        return true;
      });
    result.support = support.map((p) => p.meeting);
    if (support.length < 2 || !support.some((p) => p.direct)) return result;
    result.repeated = scope;
    if (support.filter((p) => p.direct).length >= 2 || q.named.includes(scope)) result.accepted = scope;
    return result;
  }
  return { groups, predict, edges: edges.length };
}
