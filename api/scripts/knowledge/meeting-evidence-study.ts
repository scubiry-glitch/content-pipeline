import type { BusinessMeeting, BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import type { Review } from '../../src/modules/meeting-notes/scope/projectBoundaries.js';
import {
  sourceLocator,
  type readActionAnchors,
} from '../../src/modules/meeting-notes/scope/actionSources.js';
import { readDelivery } from '../../src/modules/meeting-notes/scope/deliveryEvidence.js';
import { meetingFamilies } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';

type Input = {
  workspace: string;
  docs: (BusinessMeeting & { workspace: string })[];
  catalog: (BusinessScope & { workspace: string; createdAt?: string })[];
  anchors: Awaited<ReturnType<typeof readActionAnchors>>;
  // The caller has already limited the two membership sets to the same workspace.
  refs: { meetingId: string; scopeId: string; kind: string }[];
  reviews: Review[];
  deny: ReadonlySet<string>;
  covered: { first: Set<string>; back: Set<string> };
};
const norm = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\s+/g, '');
const distinct = <T>(xs: T[]) => [...new Set(xs)];
const only = (xs: string[]) => (distinct(xs).length === 1 ? xs[0] : undefined);
type Judge = (xs: string[]) => Promise<string[]>;

async function prepare(input: Input, judge: Judge) {
  const { workspace: ws, deny, anchors } = input;
  if (!ws) throw Error('workspace required');
  const docs = input.docs.filter((d) => d.workspace === ws);
  const families = meetingFamilies(
    docs,
    new Map(docs.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const projects = input.catalog.filter(
    (s) => s.workspace === ws && s.kind === 'project' && s.status === 'active',
  );
  const names = distinct(
    projects
      .flatMap((s) => [s.name, ...(s.aliases ?? [])])
      .map(norm)
      .filter((x) => x.length >= 2),
  ).sort((a, b) => b.length - a.length);
  const mask = (t: string) => names.reduce((s, n) => s.replaceAll(n, ' '), norm(t));
  const rows = docs
    .map((d) => {
      const labels = (kind: string) =>
        distinct(
          input.refs
            .filter((r) => r.kind === kind && r.meetingId === d.id && !deny.has(d.id + ':' + r.scopeId))
            .map((r) => r.scopeId),
        );
      const ids = labels('project'),
        project = only(ids);
      const p = projects.find((s) => s.id === project);
      const locate = sourceLocator(d.text);
      const actions = d.nodes
        .flatMap((n) => {
          if (n.kind !== 'mn.commitment' || !n.originalAction || !n.sourceText || !n.quote) return [];
          const proof = locate(
            n.quote,
            anchors
              .filter((a) => a.workspace === ws && a.meeting === d.id && a.key === n.key)
              .flatMap((a) => a.turns),
          );
          return proof
            ? [{ turn: proof.turn, actor: n.actor, text: mask(n.sourceText), context: mask(proof.context) }]
            : [];
        })
        .sort((a, b) => a.turn - b.turn);
      const review = input.reviews
        .filter((r) => r.workspace === ws && r.meeting === d.id && r.scope === project && r.accepted && r.at)
        .map((r) => r.at)
        .sort()
        .at(-1);
      return {
        id: d.id,
        when: d.when,
        family: families.get(d.id) ?? d.id,
        body: mask(d.text),
        ids,
        project,
        active: !!p,
        created: p?.createdAt,
        review,
        owners: distinct(actions.flatMap((a) => (a.actor ? [a.actor] : []))),
        clients: labels('client'),
        recipients: [] as string[],
        actions,
      };
    })
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  const cases = rows.flatMap((row) =>
    row.actions
      .filter((a, i, xs) => xs.findIndex((x) => x.turn === a.turn || x.text === a.text) === i)
      .slice(0, 3)
      .map((a) => ({ a, row })),
  );
  const results = await judge(cases.map(({ a }) => a.text));
  if (results.length !== cases.length) throw Error('delivery count mismatch');
  results.forEach((s, i) => {
    const { a, row } = cases[i],
      recipient = s.split('|')[1]?.trim();
    if (
      recipient &&
      recipient !== '-' &&
      readDelivery(a.text, a.context, recipient, s, [])?.role === 'recipient' &&
      !row.recipients.includes(recipient)
    )
      row.recipients.push(recipient);
  });
  return { rows, cases: cases.length };
}
type Row = Awaited<ReturnType<typeof prepare>>['rows'][number];

// A fixed, label-free representation also works at arrival. No IDF estimated on future meetings.
function similarities(rows: Row[]) {
  const matrix = rows.map(() => new Float64Array(rows.length));
  const index = new Map<string, [number, number][]>();
  rows.forEach(({ body }, i) => {
    const freq = new Map<string, number>();
    for (const [span] of body.matchAll(/[a-z0-9]{2,}|[\p{Script=Han}]{2,}/gu)) {
      for (let j = 1; j < span.length; j++) {
        const term = span.slice(j - 1, j + 1);
        freq.set(term, (freq.get(term) ?? 0) + 1);
      }
    }
    let sq = 0;
    for (const n of freq.values()) sq += (1 + Math.log(n)) ** 2;
    for (const [term, n] of freq) {
      const x = (1 + Math.log(n)) / Math.sqrt(sq);
      const prior = index.get(term) ?? [];
      for (const [j, y] of prior) {
        matrix[i][j] += x * y;
        matrix[j][i] += x * y;
      }
      prior.push([i, x]);
      index.set(term, prior);
    }
    matrix[i][i] = sq ? 1 : 0;
  });
  const ids = new Map(rows.map((r, i) => [r, i]));
  return (a: Row, b: Row) => matrix[ids.get(a)!][ids.get(b)!];
}
function overlap(a: string[], b: string[]) {
  return a.length && b.length ? a.filter((v) => b.includes(v)).length / Math.sqrt(a.length * b.length) : 0;
}
function winner(xs: { id: string; score: number }[]) {
  const best = Math.max(0, ...xs.map((x) => x.score));
  return best > 0 ? only(xs.filter((x) => best - x.score < 1e-10).map((x) => x.id)) : undefined;
}
const count = () => ({ selected: 0, hit: 0, conflict: 0, unknown: 0, ambiguous: 0 });
function tally(c: ReturnType<typeof count>, q: Row, choice?: string) {
  if (!choice) return;
  c.selected++;
  if (!q.ids.length) c.unknown++;
  else if (!q.project) c.ambiguous++;
  else if (choice === q.project) c.hit++;
  else c.conflict++;
}
const total = () => ({
  total: 0,
  sources: 0,
  sameAvailable: 0,
  withoutProject: 0,
  nearest: count(),
  centroid: count(),
  owner: count(),
  recipient: count(),
  both: count(),
});
type Metric = ReturnType<typeof total>;
type Similarity = ReturnType<typeof similarities>;
function rank(q: Row, pool: Row[], sim: Similarity) {
  const nearest = (key?: 'owners' | 'recipients') => {
    const matches = pool.map((p) => ({
      id: p.project!,
      score: sim(q, p),
      extra: key ? overlap(q[key], p[key]) : 0,
    }));
    const best = Math.max(0, ...matches.map((m) => m.extra));
    return winner(matches.filter((m) => m.extra === best));
  };
  // The unit centroid of all examples gives each project a single vote.
  const centroid = winner(
    distinct(pool.map((r) => r.project!)).map((id) => {
      const group = pool.filter((r) => r.project === id);
      const sq = group.reduce((sum, x) => sum + group.reduce((s, y) => s + sim(x, y), 0), 0);
      return { id, score: sq ? group.reduce((s, p) => s + sim(q, p), 0) / Math.sqrt(sq) : 0 };
    }),
  );
  const first = nearest(),
    owner = nearest('owners'),
    recipient = nearest('recipients');
  return { nearest: first, centroid, owner, recipient, both: first === centroid ? first : undefined };
}
function measure(m: Metric, q: Row, pool: Row[], picks: ReturnType<typeof rank>) {
  m.total++;
  if (!q.ids.length) m.withoutProject++;
  if (pool.length) m.sources++;
  if (pool.some((p) => p.project === q.project)) m.sameAvailable++;
  for (const key of ['nearest', 'centroid', 'owner', 'recipient', 'both'] as const)
    tally(m[key], q, picks[key]);
}
const change = () => ({ informative: 0, fixed: 0, lost: 0, kept: 0, stillWrong: 0 });
function compare(
  q: Row,
  sources: Row[],
  sim: Similarity,
  counters: Record<'clients' | 'owners' | 'recipients', ReturnType<typeof change>>,
) {
  const cases = sources.slice().sort((a, b) => sim(q, b) - sim(q, a));
  const a = cases.find((x) => x.project === q.project),
    b = cases.find((x) => x.project !== q.project);
  if (!a || !b || Math.abs(sim(q, a) - sim(q, b)) < 1e-10) return;
  const correct = sim(q, a) > sim(q, b);
  for (const key of ['clients', 'owners', 'recipients'] as const) {
    const advantage = overlap(q[key], a[key]) - overlap(q[key], b[key]);
    if (!advantage) continue;
    const c = counters[key];
    c.informative++;
    c[advantage > 0 ? (correct ? 'kept' : 'fixed') : correct ? 'lost' : 'stillWrong']++;
  }
}

export async function evidenceStudy(input: Input, judge: Judge) {
  const { rows, cases } = await prepare(input, judge);
  const sim = similarities(rows);
  const versions = new Map<string, Row[]>();
  for (const row of rows) versions.set(row.family, [...(versions.get(row.family) ?? []), row]);
  const eligible = rows.filter((r) => r.active && r.project && r.when && r.body.trim());
  const stable = [...versions.values()].flatMap((xs) => {
    const sample = xs.filter((r) => eligible.includes(r));
    return only(xs.flatMap((r) => r.ids)) && sample.length ? [sample[0]] : [];
  });
  // Deliberately privileged comparison only. No inferred memberships are returned.
  const assay = { ...total(), clients: change(), owners: change(), recipients: change() };
  for (const q of stable) {
    const pool = stable.filter((p) => p !== q);
    if (!pool.some((p) => p.project === q.project) || !pool.some((p) => p.project !== q.project)) continue;
    measure(assay, q, pool, rank(q, pool, sim));
    compare(q, pool, sim, assay);
  }
  // Two intentionally optimistic counterfactuals use other meetings' eventual labels.
  // They only diagnose the cost of feedback delay and of late catalog creation.
  function phase(mode: 'first' | 'back' | 'immediate' | 'discovered') {
    const first = mode !== 'back';
    const reviewed = mode === 'first' || mode === 'back';
    const all = total(),
      open = total();
    const covered = first ? input.covered.first : input.covered.back;
    for (const q of rows) {
      const seen = new Set<string>();
      const pool = eligible.filter((p) => {
        if (
          !q.when ||
          p.family === q.family ||
          seen.has(p.family) ||
          (reviewed && !p.review) ||
          input.deny.has(q.id + ':' + p.project)
        )
          return false;
        if (
          first &&
          (p.when >= q.when ||
            (mode !== 'discovered' && (!p.created || p.created >= q.when)) ||
            (reviewed && p.review! >= q.when))
        )
          return false;
        const labels = versions
          .get(p.family)!
          .filter(
            (r) => !first || (r.when && r.when < q.when && (!reviewed || (r.review && r.review < q.when))),
          )
          .flatMap((r) => r.ids);
        if (only(labels) !== p.project) return false;
        seen.add(p.family);
        return true;
      });
      const picks = rank(q, pool, sim);
      measure(all, q, pool, picks);
      if (!covered.has(q.id)) measure(open, q, pool, picks);
    }
    return { all, open, baseline: covered.size };
  }
  return {
    total: rows.length,
    families: versions.size,
    stable: stable.length,
    cases,
    recipients: rows.filter((r) => r.recipients.length).length,
    owners: rows.filter((r) => r.owners.length).length,
    assay,
    first: phase('first'),
    immediate: phase('immediate'),
    discovered: phase('discovered'),
    back: phase('back'),
  };
}
