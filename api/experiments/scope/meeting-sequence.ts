import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { workTerms } from '../../src/modules/meeting-notes/scope/workProfiles.js';
import type { ProjectEdge } from '../../src/modules/meeting-notes/scope/projectContinuation.js';
import { shortlistReport, type Reranking } from './meeting-shortlist.js';
import { earlyLinks } from './meeting-early-links.js';

type Args = Parameters<typeof shortlistReport>;
type Doc = Args[0]['docs'][number] & {
  text: string;
  nodes: {
    kind: string;
    key?: string;
    actor?: string;
    sourceText?: string;
    quote?: string;
    originalAction?: boolean;
  }[];
};
type Context = {
  days: ReadonlyMap<string, string>;
  edges: ProjectEdge[];
  edgeTimes?: ReadonlyMap<string, string>;
};
export async function readEdgeTimes(db: SuggestDb, ws: string, edges: ProjectEdge[]) {
  const ids = edges.filter((e) => e.workspaceId === ws && e.id).map((e) => e.id);
  if (!ws || !ids.length) return new Map<string, string>();
  const { rows } = await db.query(
    `SELECT id::text AS id,
 to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
 FROM mn_relations WHERE workspace_id=$1 AND id::text=ANY($2::text[]) AND layer='L2' AND status='active'`,
    [ws, ids],
  );
  return new Map<string, string>(rows.map((r) => [r.id, r.at]));
}
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const epoch = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return NaN;
  const t = Date.parse(s + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s ? t / 86400000 : NaN;
};
const zero = () => ({ time: 0, delivery: 0, decision: 0, change: 0, owner: 0, edge: 0, at: '' });
type Pair = ReturnType<typeof zero>;
function actions(doc: Doc) {
  const body = norm(doc.text);
  return doc.nodes.flatMap((n) => {
    if (
      !n.key ||
      !n.originalAction ||
      !n.sourceText ||
      !n.quote ||
      !['mn.commitment', 'mn.decision'].includes(n.kind)
    )
      return [];
    const quote = norm(n.quote);
    if (quote.length < 6 || !body.includes(quote)) return [];
    const terms = workTerms(n.sourceText, ' ', quote);
    const commitment = n.kind === 'mn.commitment';
    return [{ key: n.key, commitment, owner: commitment ? n.actor : undefined, terms: new Set(terms) }];
  });
}
type Row = { d: Doc; day: number; actions: ReturnType<typeof actions> };
function evidence(now: Row, old: Row, edges: ProjectEdge[], times?: ReadonlyMap<string, string>) {
  const p = zero();
  function mark(id: string) {
    p.edge = 1;
    const at = times?.get(id);
    if (at && (!p.at || at < p.at)) p.at = at;
  }
  p.time = 1 / Math.sqrt(1 + (now.day - old.day) / 7);
  for (const a of old.actions) {
    for (const b of now.actions) {
      const terms = [...a.terms].filter((t) => b.terms.has(t));
      if (terms.length < 2 && !terms.some((t) => t.length >= 3)) continue;
      const score = (2 * terms.length) / (a.terms.size + b.terms.size);
      const axis = a.commitment !== b.commitment ? 'change' : a.commitment ? 'delivery' : 'decision';
      p[axis] = Math.max(p[axis], score);
      if (a.owner && a.owner === b.owner) p.owner = Math.max(p.owner, score);
    }
    for (const e of edges) {
      if (!e.id || e.target !== a.key) continue;
      const quote = norm(e.quote);
      if (quote.length < 6 || !norm(now.d.text).includes(quote)) continue;
      if (
        a.commitment &&
        e.source === 'mn.meeting:' + now.d.id &&
        ['progresses', 'completes'].includes(e.rel)
      )
        mark(e.id);
      if (
        !a.commitment &&
        ['based_on', 'reaffirms'].includes(e.rel) &&
        now.actions.some((t) => !t.commitment && t.key === e.source)
      )
        mark(e.id);
    }
  }
  return p;
}
// Ingestion gates availability. Meeting day determines the direction of work,
// including in backfill when a later meeting may supply the evidence.
export function sequenceIndex(workspace: string, docs: Doc[], context: Context) {
  if (!workspace) throw Error('workspace required');
  const rows = new Map(
    docs
      .filter((d) => d.workspace === workspace)
      .map((d) => [d.id, { d, day: epoch(context.days.get(d.id) ?? ''), actions: actions(d) }]),
  );
  const byPair = new Map<string, ProjectEdge[]>();
  const key = (a: string, b: string) => JSON.stringify([a, b]);
  for (const edge of context.edges)
    if (edge.workspaceId === workspace) {
      const k = key(edge.meeting, edge.prior);
      byPair.set(k, [...(byPair.get(k) ?? []), edge]);
    }
  const cache = new Map<string, Pair>();
  return (target: string, source: string, first: boolean) => {
    const t = rows.get(target),
      s = rows.get(source);
    if (
      !t ||
      !s ||
      (t.d.family || target) === (s.d.family || source) ||
      !Number.isFinite(t.day) ||
      !Number.isFinite(s.day) ||
      t.day === s.day
    )
      return zero();
    if (first && (!s.d.when || !t.d.when || s.d.when >= t.d.when || s.day > t.day)) return zero();
    const [now, old] = s.day < t.day ? [t, s] : [s, t];
    const k = key(now.d.id, old.d.id);
    if (!cache.has(k)) cache.set(k, evidence(now, old, byPair.get(k) ?? [], context.edgeTimes));
    return cache.get(k)!;
  };
}
type Mode = 'calendar' | 'task' | 'sequence' | 'linked';
const work = (p: Pair) => Math.max(p.delivery, p.decision, p.change);
const continuity = (p: Pair) => p.time * (work(p) + p.owner);

// Maxima identify a source that actually supports this label. Only combine
// responsibility and content on a single matched pair, never across donors.
function features(
  pair: ReturnType<typeof sequenceIndex>,
  first: boolean,
  mode: Mode,
): NonNullable<Reranking['features']> {
  return (target, sources) => {
    const support = new Map<string, number[]>();
    const empty = () => Array<number>({ calendar: 1, task: 5, sequence: 7, linked: 8 }[mode]).fill(0);
    for (const { d, ids } of sources) {
      const p = pair(target, d.id, first);
      if (!p.time) continue;
      const x = [p.time, p.delivery, p.decision, p.change, p.time * work(p), p.owner, continuity(p), p.edge];
      for (const id of ids) {
        const v = support.get(id) ?? empty();
        for (let i = 0; i < v.length; i++) v[i] = Math.max(v[i], x[i]);
        support.set(id, v);
      }
    }
    return (id) => support.get(id) ?? empty();
  };
}
type Axis = 'project' | 'client' | 'any';
type Measure = { one: boolean; five: boolean };
function capture() {
  const rows = new Map<string, Record<Axis, Measure>>();
  const blank = () => ({ one: false, five: false });
  const observe: Reranking['observe'] = (meeting, kind, one, five) => {
    const entry = rows.get(meeting) ?? { project: blank(), client: blank(), any: blank() };
    entry[kind] = { one, five };
    entry.any.one ||= one;
    entry.any.five ||= five;
    rows.set(meeting, entry);
  };
  return { rows, observe };
}
function compare(before: ReturnType<typeof capture>, after: ReturnType<typeof capture>) {
  function axis(k: Axis) {
    const m = { missed: 0, recovered: 0, lost: 0, retained: 0 };
    for (const [id, t] of before.rows) {
      const x = t[k],
        y = after.rows.get(id)?.[k];
      if (!y || x.five !== y.five) throw Error('shortlist recall changed');
      if (x.one) m[y.one ? 'retained' : 'lost']++;
      else if (x.five) {
        m.missed++;
        if (y.one) m.recovered++;
      }
    }
    return m;
  }
  return { project: axis('project'), client: axis('client'), any: axis('any') };
}
export function sequenceReport(
  input: Args[0] & { docs: Doc[] },
  layers: Args[1],
  first: boolean,
  weight: Args[3],
  records: Args[4],
  streams: Args[5],
  context: Context,
) {
  const pair = sequenceIndex(input.workspace, input.docs, context);
  const base = capture();
  const baseline = shortlistReport(input, layers, first, weight, records, streams, { observe: base.observe });
  function replay(mode: Mode) {
    const next = capture();
    const { trial, select, any, gain, total } = shortlistReport(
      input,
      layers,
      first,
      weight,
      records,
      streams,
      { observe: next.observe, features: features(pair, first, mode) },
    );
    return { delta: compare(base, next), trial, select, any, gain, total };
  }
  const coldReplay = (f: (p: Pair, weight: number) => number) =>
    earlyLinks(input, (a, b) => f(pair(a, b, true), weight(a, b)));
  // Post-hoc only. The edge timestamp never changes a score or a winner.
  const edgeTime = { before: 0, later: 0, unknown: 0 };
  const auditEdge = (t: string, s: string, created: (string | undefined)[]) => {
    const at = pair(t, s, true).at;
    if (!at || created.some((x) => !x)) edgeTime.unknown++;
    else if (created.every((x) => x && at < x)) edgeTime.before++;
    else edgeTime.later++;
  };
  const cold = first
    ? {
        calendar: coldReplay((p) => p.time),
        dated: coldReplay((p, w) => p.time * w),
        task: coldReplay((p) => p.time * work(p)),
        work: coldReplay((p) => continuity(p)),
        combined: coldReplay((p, w) => p.time * w + continuity(p)),
        linked: coldReplay((p, w) => p.edge + p.time * w + continuity(p)),
        ownerOnly: coldReplay((p) => p.time * p.owner),
        edgeOnly: earlyLinks(
          input,
          (t, s) => {
            const p = pair(t, s, true);
            return p.time * p.edge;
          },
          auditEdge,
        ),
        changeOnly: coldReplay((p) => p.time * p.change),
      }
    : undefined;
  return {
    baseline,
    edgeTime: first ? edgeTime : undefined,
    cold,
    calendar: replay('calendar'),
    task: replay('task'),
    sequence: replay('sequence'),
    linked: replay('linked'),
  };
}
