import type { BusinessMeeting, BusinessScope } from './businessScope.js';
import { workTerms } from './workProfiles.js';

export type ProjectEdge = {
  workspaceId: string;
  id: string;
  meeting: string;
  prior: string;
  source: string;
  target: string;
  rel: string;
  quote: string;
};
type Trace = {
  meeting: string;
  prior: string;
  scope: string;
  reason: 'relation' | 'rendition';
  from: string;
  to: string;
  edge?: string;
  unnamed: boolean;
};
const norm = (v: string) => v.normalize('NFKC').trim().toLowerCase();
const compact = (v: string) => norm(v).replace(/\s+/g, '');
const negative = /仅提及|备选|未入选|不涉及|无关|不属于|不参与|不归属|排除在外/;
const veto = /仅提及|举例|比如|例如|备选|未入选|不涉及|无关|不属于|不参与|不归属|排除在外/;
const match = (s: string, n: string) =>
  s.includes(n) && (!/^[a-z0-9]+$/.test(n) || s.split(/[^a-z0-9]+/).includes(n));

function prepareCatalog(catalog: BusinessScope[]) {
  const labels = catalog
    .flatMap((s) =>
      [s.name, ...(s.aliases ?? [])]
        .map(norm)
        .filter((t) => t.length >= 2)
        .map((n) => ({ s, n })),
    )
    .sort((a, b) => b.n.length - a.n.length);
  const projects = catalog
    .filter((s) => s.kind === 'project')
    .map((s) => {
      const names = labels
        .filter((t) => t.s === s && !labels.some((l) => l.s !== s && l.n === t.n))
        .map((t) => t.n);
      const longer = labels.filter((t) => t.s !== s && names.some((n) => t.n.includes(n)));
      const mentions = (text: string) => {
        if (!names.some((n) => match(text, n))) return false;
        const stripped = longer.reduce((v, t) => v.replaceAll(t.n, ' '), text);
        return names.some((n) => match(stripped, n));
      };
      return { s, mentions };
    });
  const clean = (text: string) => labels.reduce((v, t) => v.replaceAll(t.n, ' '), text);
  return { projects, clean };
}
function prepare(m: BusinessMeeting, clean: (s: string) => string) {
  const text = norm(m.text),
    title = norm(m.title),
    goals = m.goals.map(norm);
  const clauses = (title ? text.replaceAll(title, ' ') : text).split(/[。!?;\n]/);
  const body = clauses.filter((t) => !veto.test(t)).join('。');
  const raw = clean(body);
  const nodes = m.nodes
    .filter((n) => n.key && ['mn.decision', 'mn.commitment', 'mn.question'].includes(n.kind))
    .map((n) => {
      const value = norm(n.text);
      const terms = workTerms(clean(value), ' ', raw);
      return { key: n.key, kind: n.kind, value, terms: new Set(terms) };
    });
  const actions = nodes.filter((n) => n.kind !== 'mn.question' && !veto.test(n.value));
  const excluded = [title, ...goals, ...nodes.map((n) => n.value), ...clauses].filter((t) =>
    negative.test(t),
  );
  if (veto.test(title)) excluded.push(title);
  return {
    id: m.id,
    when: m.when,
    family: m.family || compact(text),
    body,
    text: compact(text),
    grounded: compact(body),
    title,
    goals,
    nodes,
    actions,
    excluded,
  };
}
type Doc = ReturnType<typeof prepare>;
type Node = Doc['nodes'][number];
type Project = ReturnType<typeof prepareCatalog>['projects'][number];

// A meeting-level progress edge can only point back to the commitment.
// For a decision link both of the specific endpoints must supply the evidence.
function connected(edge: ProjectEdge, m: Doc, p: Doc): [Node, Node][] {
  const to = p.nodes.find((t) => t.key === edge.target);
  const quote = compact(edge.quote);
  if (
    !to ||
    !edge.id ||
    quote.length < 6 ||
    !m.text.includes(quote) ||
    !m.grounded.includes(quote) ||
    veto.test(quote) ||
    veto.test(to.value)
  )
    return [];
  if (
    edge.source === 'mn.meeting:' + m.id &&
    ['progresses', 'completes'].includes(edge.rel) &&
    to.kind === 'mn.commitment'
  ) {
    return m.actions.map((from) => [from, to]);
  }
  const from = m.actions.find((t) => t.key === edge.source);
  if (!from) return [];
  if (edge.rel === 'same_as' && from.kind === to.kind) return [[from, to]];
  if (from.kind !== 'mn.decision') return [];
  if (to.kind === 'mn.question' && edge.rel === 'resolves') return [[from, to]];
  if (to.kind === 'mn.decision' && ['based_on', 'reaffirms'].includes(edge.rel)) return [[from, to]];
  return [];
}
export function supportsExecution(m: Doc, p: Doc, from: Node, to: Node, edge?: ProjectEdge) {
  const quote = edge && compact(edge.quote);
  const shared = [...from.terms].filter((t) => to.terms.has(t) && (!quote || match(quote, t)));
  if (!shared.some((t) => t.length >= 3) && shared.length < 2) return false;
  const focus = (d: Doc) =>
    [d.title, ...d.goals].some((g) => !veto.test(g) && shared.some((t) => match(g, t)));
  return focus(m) && focus(p);
}
function anchor(p: Doc, candidates: Project[], deny: ReadonlySet<string>) {
  const active = candidates.filter(
    ({ mentions }) =>
      mentions(p.title) || (p.goals.some(mentions) && p.actions.some((a) => mentions(a.value))),
  );
  if (active.length !== 1) return;
  const selected = active[0];
  const { s, mentions } = selected;
  if (
    s.status !== 'active' ||
    deny.has(p.id + ':' + s.id) ||
    p.excluded.some(mentions) ||
    !mentions(p.body) ||
    !p.actions.some((a) => mentions(a.value))
  )
    return;
  return selected;
}

export function projectEvidence(
  docs: BusinessMeeting[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
) {
  const { projects, clean } = prepareCatalog(catalog);
  const rows = docs
    .filter((m) => m.when && m.text.trim())
    .map((m) => prepare(m, clean))
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  const anchors = new Map(rows.map((p) => [p.id, anchor(p, projects, deny)]));
  return { projects, rows, anchors };
}

// One hop only. Anchors come from the source meeting's own goal and execution.
// No previous classifier decisions or membership labels enter this function.
export function projectContinuation(
  ws: string,
  docs: BusinessMeeting[],
  edges: ProjectEdge[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  ranks: ReadonlyMap<string, string>,
  first: boolean,
) {
  if (!ws) return [];
  const { projects, rows, anchors } = projectEvidence(docs, catalog, deny);
  const bySource = new Map<string, ProjectEdge[]>();
  for (const e of [...edges].sort((a, b) => a.id.localeCompare(b.id))) {
    if (e.workspaceId !== ws || !e.id || e.meeting === e.prior) continue;
    if (!bySource.has(e.meeting)) bySource.set(e.meeting, []);
    bySource.get(e.meeting)!.push(e);
  }
  const result: Trace[] = [];
  for (const m of rows) {
    const links = bySource.get(m.id) ?? [];
    const candidates = new Map<string, Trace>();
    for (const p of rows) {
      if (m.id === p.id || (first && p.when >= m.when)) continue;
      const selected = anchors.get(p.id);
      if (!selected) continue;
      const { s, mentions } = selected;
      if (
        deny.has(m.id + ':' + s.id) ||
        m.excluded.some(mentions) ||
        projects.some((q) => q !== selected && (q.mentions(m.title) || m.goals.some(q.mentions)))
      )
        continue;
      const same = m.family === p.family;
      const unnamed = !mentions(m.body);
      const record = (from: Node, to: Node, edge?: ProjectEdge) => {
        if (projects.some((q) => q !== selected && (q.mentions(from.value) || q.mentions(to.value)))) return;
        if (!supportsExecution(m, p, from, to, edge)) return;
        if (!candidates.has(s.id))
          candidates.set(s.id, {
            meeting: m.id,
            prior: p.id,
            scope: s.id,
            reason: edge ? 'relation' : 'rendition',
            from: from.key,
            to: to.key,
            edge: edge?.id,
            unnamed,
          });
      };
      if (same) {
        // Different renditions of one meeting are never independent witnesses.
        if (unnamed || !mentions(p.title) || ranks.get(p.id) !== s.id) continue;
        for (const from of m.actions) for (const to of p.actions) record(from, to);
      } else {
        for (const edge of links) {
          if (edge.prior !== p.id) continue;
          for (const [from, to] of connected(edge, m, p)) {
            if (!mentions(to.value)) continue;
            if (unnamed && (!mentions(p.title) || ranks.get(p.id) !== s.id)) continue;
            record(from, to, edge);
          }
        }
      }
    }
    if (candidates.size !== 1) continue;
    const [only] = candidates.values();
    const rank = ranks.get(m.id);
    const copy =
      only.reason === 'rendition' && !rank && rows.find((p) => p.id === only.prior)?.text === m.text;
    if (rank === only.scope || copy) result.push(only);
  }
  return result;
}
