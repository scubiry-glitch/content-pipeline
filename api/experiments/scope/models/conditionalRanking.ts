import { sourceLocator, type readActionAnchors } from '../../../src/modules/meeting-notes/scope/actionSources.js';
import { type IntakeCohort, type prepareIntake } from '../../../scripts/knowledge/scope/intakeRetrieval.js';

type Kind = 'project' | 'client';
type Index = Awaited<ReturnType<typeof prepareIntake>>;
type Encoder = Parameters<typeof prepareIntake>[1];
export type Sample = IntakeCohort & {
  nodes: ReadonlyMap<string, { key: string; originalAction?: boolean; quote?: string }[]>;
  anchors: Awaited<ReturnType<typeof readActionAnchors>>;
  runs: ReadonlyMap<string, string>;
};

export function groundedActions(input: Sample, first: boolean) {
  const result = new Map<string, string>();
  for (const d of input.docs) {
    if (d.workspace !== input.workspace) continue;
    const end = input.runs.get(d.id);
    if (first && !end) continue;
    const locate = sourceLocator(d.text),
      quotes = new Set<string>();
    for (const n of input.nodes.get(d.id) ?? []) {
      if (!n.originalAction || !n.quote) continue;
      const marks = input.anchors.filter(
        (a) => a.workspace === d.workspace && a.meeting === d.id && a.key === n.key,
      );
      if (!marks.length || marks.some((a) => !a.at || !d.when || a.at < d.when || (first && a.at > end!)))
        continue;
      if (
        locate(
          n.quote,
          marks.flatMap((a) => a.turns ?? []),
        )
      )
        quotes.add(n.quote);
    }
    if (quotes.size) result.set(d.id, [...quotes].sort().join('\n'));
  }
  return result;
}
type Pair = { project: string[]; client: string[] };
type Peer = Pair & { body: number; title: number; action: number };
function dot(x: number[], y: number[]) {
  if (!x.length || !y.length) return 0;
  if (x.length !== y.length) throw Error('inconsistent embedding size');
  return x.reduce((a, v, i) => a + v * y[i], 0);
}
function vector(xs: number[][]) {
  if (!xs.length) return [];
  const total = xs[0].map((_, i) => xs.reduce((v, x) => v + x[i], 0));
  const len = Math.sqrt(dot(total, total));
  if (!Number.isFinite(len) || !len) throw Error('bad embedding');
  return total.map((v) => v / len);
}
function winner(scores: Map<string, number>, countTies = false) {
  const sorted = [...scores].sort((a, b) => b[1] - a[1]);
  if (!sorted.length || sorted[0][1] <= 0 || (!countTies && sorted[0][1] - (sorted[1]?.[1] ?? 0) < 1e-9))
    return;
  return { id: sorted[0][0], score: sorted[0][1] };
}
// Mid-ranks give repeated content equal weight. Remove the mean within each
// comparison group so a shared counterparty cannot explain a project choice.
function centered(values: number[]) {
  const sum = values.reduce((a, v) => a + v, 0);
  return values.map((v) => v - sum / values.length);
}
function ranks(xs: number[]) {
  const order = xs.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const result = xs.map(() => 0);
  for (let i = 0; i < order.length; ) {
    let j = i + 1;
    while (j < order.length && Math.abs(order[j].v - order[i].v) < 1e-9) j++;
    for (let k = i; k < j; k++) result[order[k].i] = (i + j - order.length) / order.length;
    i = j;
  }
  return result;
}
function contrast(values: number[], labels: string[][], countTies = false) {
  const sums = new Map<string, number>(),
    counts = new Map<string, number>();
  for (let i = 0; i < values.length; i++)
    for (const id of labels[i]) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
      sums.set(id, (sums.get(id) ?? 0) + values[i]);
    }
  const candidates = new Map<string, number>();
  for (const [id, n] of counts) {
    const other = labels.length - n;
    if (n < 2 || other < 2) continue;
    // Standardize by the finite-population scale of a random subset of n families.
    candidates.set(id, sums.get(id)! / Math.sqrt((n * other) / labels.length));
  }
  return winner(candidates, countTies);
}
function trial(peers: Peer[], kind: Kind) {
  const sample = peers.filter((p) => p[kind].length);
  const labels = sample.map((p) => p[kind]);
  const body = ranks(sample.map((p) => p.body));
  const title = ranks(sample.map((p) => p.title));
  const work = ranks(sample.map((p) => p.action));
  const mix = body.map((v, i) => v + title[i] + work[i]);
  const best = contrast(mix, labels);
  // Randomize whole sets of labels, preserving prevalence and joint membership.
  // Each draw competes with the best observed class, not a pre-selected one.
  let seed = 7919,
    exceedances = 0;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  let shuffled: string | undefined;
  for (let t = 0; t < 39; t++) {
    const perm = labels.slice();
    for (let j = perm.length - 1; j > 0; j--) {
      const k = Math.floor(random() * (j + 1));
      [perm[k], perm[j]] = [perm[j], perm[k]];
    }
    // A tied null maximum still counts against the observed winner.
    const alt = contrast(mix, perm, true);
    if (!t) shuffled = contrast(mix, perm)?.id;
    if (best && alt && alt.score >= best.score - 1e-9) exceedances++;
  }
  const strata = new Map<string, number[]>();
  for (const [i, p] of sample.entries()) {
    const group = p[kind === 'project' ? 'client' : 'project'];
    if (group.length === 1) strata.set(group[0], [...(strata.get(group[0]) ?? []), i]);
  }
  const x: number[] = [],
    y: string[][] = [];
  for (const indexes of strata.values()) {
    if (new Set(indexes.flatMap((i) => labels[i])).size < 2) continue;
    x.push(...centered(indexes.map((i) => mix[i])));
    y.push(...indexes.map((i) => labels[i]));
  }
  return {
    ranked: best?.id,
    tested: exceedances <= 1 ? best?.id : undefined,
    shuffled,
    exceedances,
    matched: contrast(x, y)?.id,
    work: contrast(work, labels)?.id,
    body: contrast(body, labels)?.id,
  };
}

export async function conditionalRanks(input: Sample, index: Index, first: boolean, encode: Encoder) {
  const { workspace } = input;
  if (!workspace || workspace !== index.workspace) throw Error('workspace mismatch');
  const actions = groundedActions(input, first);
  const catalog = input.catalog.filter((s) => s.workspace === workspace && s.status === 'active');
  const texts = [...new Set([...catalog.map((s) => s.name), ...actions.values()].filter(Boolean))];
  const encoded = texts.length ? await encode(texts) : [];
  if (encoded.length !== texts.length) throw Error('incomplete comparison');
  const vectors = new Map(texts.map((t, i) => [t, vector(encoded[i])]));
  const refs = new Map<string, Sample['refs']>();
  for (const r of input.refs) refs.set(r.meetingId, [...(refs.get(r.meetingId) ?? []), r]);
  return index.rows.flatMap((q, i) => {
    if (first && (!q.when || !input.triggered.has(q.id))) return [];
    const prior = (at?: string) => !first || !!(at && at < q.when);
    const active = new Map(catalog.filter((s) => prior(s.createdAt)).map((s) => [s.id, s]));
    const groups = new Map<string, number[]>();
    index.rows.forEach((d, j) => {
      if (d.family !== q.family && prior(d.when)) groups.set(d.family, [...(groups.get(d.family) ?? []), j]);
    });
    const action = vectors.get(actions.get(q.id) ?? '') ?? [];
    const peers: Peer[] = [];
    for (const key of [...groups.keys()].sort()) {
      const js = groups.get(key)!;
      const ids = js.map((j) => index.rows[j].id);
      const visible = ids
        .flatMap((id) => refs.get(id) ?? [])
        .filter((r) => prior(r.boundAt) && active.get(r.scopeId)?.kind === r.kind);
      const byKind = (kind: Kind) => {
        const set = [...new Set(visible.filter((r) => r.kind === kind).map((r) => r.scopeId))];
        if (kind === 'project' && set.length !== 1) return [];
        return set.filter((s) => ids.every((id) => !input.deny.has(id + ':' + s))).sort();
      };
      const project = byKind('project'),
        client = byKind('client');
      if (!project.length && !client.length) continue;
      // Select one rendition before computing affinity. Never count versions as votes.
      const j = js
        .filter((j) => index.rows[j].body.length)
        .sort(
          (a, b) =>
            index.rows[a].when.localeCompare(index.rows[b].when) ||
            index.rows[a].id.localeCompare(index.rows[b].id),
        )[0];
      if (j === undefined) continue;
      const p = index.rows[j];
      peers.push({
        project,
        client,
        body: index.pairs[i][j].body,
        title: dot(q.title, p.body),
        action: dot(action, p.body),
      });
    }
    function pick(kind: Kind) {
      const r = trial(peers, kind);
      const allowed = (id?: string) => (id && !input.deny.has(q.id + ':' + id) ? id : undefined);
      const names = [...active.values()].filter((s) => s.kind === kind && s.name.trim());
      const choose = (v: number[]) =>
        names.length < 2
          ? undefined
          : winner(new Map(names.map((s) => [s.id, dot(v, vectors.get(s.name) ?? [])])))?.id;
      const body = choose(q.body),
        heading = choose(q.title),
        anchor = choose(action);
      const name =
        body &&
        (body === heading || body === anchor) &&
        (!heading || heading === body) &&
        (!anchor || anchor === body)
          ? body
          : undefined;
      const agree = r.tested && r.tested === r.matched ? r.tested : undefined;
      return {
        history: [...new Set(peers.flatMap((p) => p[kind]))],
        name: allowed(name),
        ranked: allowed(r.ranked),
        tested: allowed(r.tested),
        matched: allowed(r.matched),
        shuffled: allowed(r.shuffled),
        work: allowed(r.work),
        body: allowed(r.body),
        agree: allowed(agree),
        exceedances: r.exceedances,
      };
    }
    return [{ meeting: q.id, project: pick('project'), client: pick('client') }];
  });
}
