import { sourceLocator, type readActionAnchors } from '../../../src/modules/meeting-notes/scope/actionSources.js';
import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { meetingFamilies } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { projectWitnesses } from './projectAffinity.js';
import { workTerms } from '../../../src/modules/meeting-notes/scope/workProfiles.js';

type Doc = BusinessMeeting & { workspace: string };
type Scope = BusinessScope & { workspace: string; createdAt?: string };
type Anchors = Awaited<ReturnType<typeof readActionAnchors>>;
type Commitment = {
  actor: string;
  key: string;
  turn: number;
  action: number;
  quote: number;
  words: Set<string>;
};
type Row = {
  id: string;
  when: string;
  family: string;
  acts: Commitment[];
  identify: (indices: number[]) => string | undefined;
};
type Pair = { q: Commitment; p: Commitment; score: number; word: boolean; distinct: boolean };
type Evidence = {
  source: string;
  project?: string;
  owners: number;
  matched: number;
  distinct: number;
  shared: boolean;
  score: number;
};
export type Assignment = {
  meeting: string;
  actions: number;
  peers: Evidence[];
  multiple: boolean;
  nearest?: string;
  aligned?: string;
  supported?: string;
  team?: string;
  repeated?: string;
  closest?: string;
  checked?: string;
  crew?: string;
  crewName?: string;
  crewWork?: string;
};
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const unique = <T>(xs: T[]) => [...new Set(xs)];
function prepare(ws: string, docs: Doc[], catalog: Scope[], anchors: Anchors, protectedNames: string[]) {
  const families = meetingFamilies(
    docs,
    new Map(docs.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const nameFor = projectWitnesses(catalog, protectedNames);
  const points = new Map<string, number[]>();
  for (const a of anchors) {
    if (a.workspace !== ws || !Array.isArray(a.turns)) continue;
    const key = JSON.stringify([a.meeting, a.key]);
    points.set(key, [...(points.get(key) ?? []), ...a.turns]);
  }
  const input: string[] = [];
  const rows = docs
    .map((d) => {
      const locate = sourceLocator(d.text);
      const acts: Commitment[] = [];
      const seen = new Set<string>();
      for (const n of d.nodes) {
        if (
          n.kind !== 'mn.commitment' ||
          !n.actor ||
          !n.originalAction ||
          !n.key ||
          !n.quote ||
          !n.sourceText
        )
          continue;
        const action = norm(n.sourceText),
          quote = norm(n.quote);
        if (!action || seen.has(action) || seen.has(quote)) continue;
        const proof = locate(quote, points.get(JSON.stringify([d.id, n.key])) ?? []);
        if (!proof || acts.some((a) => a.turn === proof.turn || a.key === n.key)) continue;
        seen.add(action);
        seen.add(quote);
        acts.push({
          key: n.key,
          turn: proof.turn,
          actor: n.actor,
          action: input.push(action) - 1,
          quote: input.push(quote) - 1,
          words: new Set(workTerms(action, '_', proof.context)),
        });
      }
      return {
        id: d.id,
        when: d.when,
        family: families.get(d.id)!,
        acts,
        identify: nameFor(
          d,
          acts.map((a) => input[a.action]),
        ),
      };
    })
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  return { input, rows };
}

function compare(q: Row, p: Row, dot: (i: number, j: number) => number): Evidence | undefined {
  const owners = unique(
    q.acts.filter((a) => p.acts.some((b) => b.actor === a.actor)).map((a) => a.actor),
  ).length;
  if (!owners) return;
  // A match must be stronger than swapping the assignments. Compare the
  // original statements and the action descriptions as separate views.
  const pairs: Pair[] = [];
  const bestQ = new Map<Commitment, number>(),
    bestP = new Map<Commitment, number>();
  for (const x of q.acts)
    for (const y of p.acts) {
      const score = Math.min(dot(x.action, y.action), dot(x.quote, y.quote));
      if (x.actor !== y.actor) {
        bestQ.set(x, Math.max(bestQ.get(x) ?? 0, score));
        bestP.set(y, Math.max(bestP.get(y) ?? 0, score));
        continue;
      }
      if (score > 0)
        pairs.push({ q: x, p: y, score, word: [...x.words].some((w) => y.words.has(w)), distinct: false });
    }
  // Mutual first choice within each owner. A single generic task cannot
  // explain multiple tasks, and a tie supplies no independent evidence.
  const matches = pairs.filter(
    (a) => !pairs.some((b) => a !== b && (a.q === b.q || a.p === b.p) && b.score >= a.score),
  );
  for (const a of matches) a.distinct = a.score > Math.max(bestQ.get(a.q) ?? 0, bestP.get(a.p) ?? 0);
  const strong = matches.filter((a) => a.distinct);
  const selected = strong.length ? strong : matches;
  const score = selected.reduce((s, a) => s + a.score, 0) / Math.sqrt(q.acts.length * p.acts.length);
  return {
    source: p.id,
    owners,
    matched: strong.length,
    distinct: unique(strong.map((a) => a.q.actor)).length,
    shared: strong.some((a) => a.word),
    score,
  };
}

function decide(q: Row, peers: Evidence[], deny: ReadonlySet<string>) {
  const row: Assignment = {
    meeting: q.id,
    actions: q.acts.length,
    peers,
    multiple: unique(peers.flatMap((p) => (p.project ? [p.project] : []))).length > 1,
  };
  // Select the source before examining its project identity. A more
  // specific team takes precedence over the score of a single actor.
  const [group, rival] = peers
    .filter((p) => p.owners >= 2)
    .sort((a, b) => b.owners - a.owners || b.score - a.score);
  if (group && (group.owners !== rival?.owners || group.score !== rival.score)) {
    row.crew = group.source;
    if (group.matched) row.crewWork = group.source;
    if (group.project && !deny.has(q.id + ':' + group.project)) row.crewName = group.project;
  }
  const [top, second] = peers.filter((p) => p.matched);
  if (top && top.score !== second?.score) row.closest = top.source;
  const eligible = peers.filter((p) => p.project && p.score > 0);
  const [one, two, three] = eligible;
  if (!one?.project || one.score === two?.score || deny.has(q.id + ':' + one.project)) return row;
  const id = one.project;
  row.nearest = id;
  // Keep unrelated assignments as alternatives. A better explanation by
  // another owner, a tie or conflicting project must not be silently dropped.
  if (!one.matched) return row;
  row.aligned = id;
  if (one.matched >= 2 && one.shared) row.supported = id;
  if (one.distinct >= 2) row.team = id;
  if (two?.project === id && two.matched && two.score !== three?.score && (one.shared || two.shared))
    row.repeated = id;
  return row;
}

// Actors are the resolved responsibility IDs supplied by rosterForBusiness.
// No inferred employer, participant label or approval enters retrieval.
export async function matchResponsibilities(
  ws: string,
  docs: Doc[],
  scopes: Scope[],
  anchors: Anchors,
  deny: ReadonlySet<string>,
  encode: (xs: string[]) => Promise<number[][][]>,
  protectedNames: string[],
) {
  if (!ws) throw Error('responsibility workspace required');
  const visible = docs.filter((d) => d.workspace === ws && d.when && d.text.trim());
  const catalog = scopes.filter((s) => s.workspace === ws && s.kind === 'project' && s.status === 'active');
  const { input, rows } = prepare(ws, visible, catalog, anchors, protectedNames);
  const vectors = input.length ? await encode(input) : [];
  const size = vectors[0]?.[0]?.length;
  if (
    vectors.length !== input.length ||
    vectors.some(([v]) => !size || v?.length !== size || !v.every(Number.isFinite) || !v.some((x) => x !== 0))
  )
    throw Error('responsibility vector mismatch');
  const dot = (i: number, j: number) => {
    const a = vectors[i][0],
      b = vectors[j][0];
    let v = 0;
    for (let k = 0; k < a.length; k++) v += a[k] * b[k];
    return v;
  };
  const first: Assignment[] = [],
    back: Assignment[] = [];
  for (const q of rows) {
    const seen = new Set<string>();
    const candidates = rows
      .flatMap((p) => {
        if (p.family === q.family || seen.has(p.family)) return [];
        seen.add(p.family);
        const evidence = compare(q, p, dot);
        return evidence ? [{ p, evidence }] : [];
      })
      .sort((a, b) => b.evidence.score - a.evidence.score);
    for (const initial of [true, false]) {
      const indices = catalog.flatMap((s, i) =>
        !initial || (s.createdAt && s.createdAt < q.when) ? [i] : [],
      );
      const peers = candidates.flatMap(({ p, evidence }) => {
        if (initial && p.when >= q.when) return [];
        const project = p.identify(indices);
        return [{ ...evidence, project: project && !deny.has(p.id + ':' + project) ? project : undefined }];
      });
      const result = decide(q, peers, deny);
      const direct = q.identify(indices);
      const candidate = result.aligned;
      if (
        candidate &&
        (!direct || direct === candidate) &&
        result.closest &&
        peers.some((p) => p.source === result.closest && p.project === candidate) &&
        (result.supported || result.team || result.repeated)
      )
        result.checked = candidate;
      (initial ? first : back).push(result);
    }
  }
  return { first, back };
}

type Review = { workspace: string; meeting: string; scope: string; accepted: boolean; at: string };
// Only for the feedback comparison. Resolve the already frozen source.
// Never search for a differently labelled neighbour after a rejection.
export function resolveTeam(
  ws: string,
  row: Assignment,
  docs: Doc[],
  catalog: Scope[],
  reviews: Review[],
  deny: ReadonlySet<string>,
  first: boolean,
  held: string[],
) {
  if (!ws || !row.crew) return;
  const visible = docs.filter((d) => d.workspace === ws && d.when && d.text.trim());
  const q = visible.find((d) => d.id === row.meeting),
    p = visible.find((d) => d.id === row.crew);
  if (!q || !p || (first && p.when >= q.when)) return;
  const families = meetingFamilies(
    visible,
    new Map(visible.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  if (families.get(q.id) === families.get(p.id) || held.some((m) => families.get(m) === families.get(p.id)))
    return;
  const labels = unique(
    reviews
      .filter(
        (r) => r.workspace === ws && r.meeting === p.id && r.accepted && r.at && (!first || r.at < q.when),
      )
      .map((r) => r.scope),
  );
  if (labels.length !== 1) return;
  const id = labels[0];
  const scope = catalog.find(
    (s) => s.workspace === ws && s.id === id && s.status === 'active' && s.kind === 'project',
  );
  if (
    !scope ||
    (first && (!scope.createdAt || scope.createdAt >= q.when)) ||
    deny.has(p.id + ':' + id) ||
    deny.has(q.id + ':' + id)
  )
    return;
  return id;
}
