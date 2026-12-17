import type { BusinessMeeting, BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import { stageStatements } from '../../src/modules/meeting-notes/scope/attribution.js';
import {
  sourceLocator,
  type readActionAnchors,
} from '../../src/modules/meeting-notes/scope/actionSources.js';
import { spokenDirectory } from '../../src/modules/meeting-notes/scope/spokenParties.js';
import { meetingFamilies } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import type { ProjectEdge } from '../../src/modules/meeting-notes/scope/projectContinuation.js';

type Doc = BusinessMeeting & { workspace: string; day: string };
type Input = {
  workspace: string;
  docs: Doc[];
  catalog: (BusinessScope & { workspace: string; createdAt?: string })[];
  anchors: Awaited<ReturnType<typeof readActionAnchors>>;
  protectedNames: string[];
  edges: ProjectEdge[];
  refs: { meetingId: string; kind: string; scopeId: string; confirmed?: boolean; boundAt?: string }[];
  deny: ReadonlySet<string>;
  covered: { first: ReadonlySet<string>; back: ReadonlySet<string> };
};
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const unique = <T>(xs: T[]) => [...new Set(xs)];
const empty = () => ({ hit: 0, conflict: 0, ambiguous: 0, unknown: 0 });
const tally = () => ({ win: 0, loss: 0, tie: 0 });
function compare(x: number, y: number, stat: ReturnType<typeof tally>) {
  stat[Math.abs(x - y) < 1e-9 ? 'tie' : x > y ? 'win' : 'loss']++;
}

function prepare(input: Input) {
  const ws = input.workspace;
  if (!ws) throw Error('workspace required');
  const all = input.docs.filter((d) => d.workspace === ws);
  const catalog = input.catalog.filter((s) => s.workspace === ws);
  const families = meetingFamilies(
    all,
    new Map(all.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const masks = unique(
    catalog
      .flatMap((s) => [s.name, ...(s.aliases ?? [])])
      .map(norm)
      .filter((n) => n.length >= 2),
  ).sort((a, b) => b.length - a.length);
  // No catalog terms (including today's aliases) can increase a source score.
  const terms = (lines: string[]) => {
    const out = new Set<string>();
    const raw = masks.reduce((s, n) => s.replaceAll(n, ' '), lines.join('。'));
    for (const token of raw.match(/[\p{L}\p{N}]+/gu) ?? []) {
      const chars = Array.from(token);
      for (let i = 1; i < chars.length; i++) out.add(chars[i - 1] + chars[i]);
    }
    return out;
  };
  const anchored = new Map<string, number[]>();
  for (const a of input.anchors)
    if (a.workspace === ws) {
      const key = JSON.stringify([a.meeting, a.key]);
      anchored.set(key, [...(anchored.get(key) ?? []), ...a.turns]);
    }
  const sorted = all
    .filter((d) => d.when && d.day && d.text.trim())
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  const seen = new Set<string>();
  const rows = sorted.flatMap((d) => {
    const family = families.get(d.id)!;
    if (seen.has(family)) return [];
    const lines = unique(stageStatements(d).map(norm).filter(Boolean));
    if (!lines.length) return [];
    seen.add(family);
    const split = Math.ceil(lines.length / 2);
    const head = terms(lines.slice(0, split)),
      tail = terms(lines.slice(split));
    const body = new Set([...head, ...tail]);
    for (const t of head) tail.delete(t);
    const locate = sourceLocator(d.text);
    const jobs = d.nodes.flatMap((n) => {
      if (
        !n.originalAction ||
        !n.key ||
        !n.quote ||
        !n.sourceText ||
        !['mn.commitment', 'mn.decision'].includes(n.kind)
      )
        return [];
      const proof = locate(n.quote, anchored.get(JSON.stringify([d.id, n.key])) ?? []);
      return proof ? [{ key: n.key, kind: n.kind, text: norm(n.sourceText), quote: norm(n.quote) }] : [];
    });
    const stage = new Set<string>();
    const suffix = lines.slice(split).join('。');
    for (const job of jobs)
      if (suffix.includes(job.quote)) {
        const quote = terms([job.quote]);
        for (const t of terms([job.text])) if (quote.has(t) && tail.has(t)) stage.add(t);
      }
    return [{ d, family, head, tail, body, jobs, stage }];
  });
  return { rows, families, catalog };
}
type Row = ReturnType<typeof prepare>['rows'][number];

// Learn how much influence a source has from the prefix alone. Each
// hypothesis mixes the workspace background and one old meeting. Include
// the background-only null. All likelihood ratios are in bits.
const strengths = [0, 1 / 64, 1 / 16, 1 / 4, 1 / 2];
const sumBits = (values: number[]) => {
  const max = Math.max(...values);
  return max + Math.log2(values.reduce((s, n) => s + 2 ** (n - max), 0));
};
type Prefix = { posterior: number[][]; seen: number[]; background: number };
function predict(pool: Row[], terms: Set<string>, prefix?: Prefix) {
  const scores = pool.map(() => strengths.map(() => 0));
  const seen = pool.map(() => 0);
  let known = 0,
    background = 0;
  const indexes: number[] = [];
  const base = strengths.map((w) => Math.log2(1 - w));
  for (const t of terms) {
    indexes.length = 0;
    let mass = 0;
    for (let i = 0; i < pool.length; i++)
      if (pool[i].body.has(t)) {
        indexes.push(i);
        mass += 1 / pool[i].body.size;
      }
    if (!indexes.length) continue;
    known++;
    background += mass / pool.length;
    for (const i of indexes) {
      seen[i]++;
      const ratio = pool.length / (pool[i].body.size * mass);
      for (let j = 1; j < strengths.length; j++)
        scores[i][j] += Math.log2(1 + (ratio * strengths[j]) / (1 - strengths[j]));
    }
  }
  const fixed: number[] = [];
  const bits: number[] = [];
  const posterior = scores.map((row, i) => {
    // Condition both distributions on not repeating a prefix token.
    // This also handles a source whose entire support was already used.
    const remainder =
      prefix && known ? (1 - prefix.seen[i] / pool[i].body.size) / (1 - prefix.background) : 1;
    const logLike = row.map(
      (v, j) => v + known * (base[j] - Math.log2(1 - strengths[j] + strengths[j] * remainder)),
    );
    fixed.push(logLike[logLike.length - 1]);
    const joint = logLike.map((s, j) => s + (prefix ? prefix.posterior[i][j] : -Math.log2(strengths.length)));
    const total = sumBits(joint);
    bits.push(total);
    return joint.map((x) => x - total);
  });
  const best = Math.max(...bits);
  const pos = bits.findIndex((v) => v === best);
  const uniqueBest = known > 0 && pos !== -1 && bits.every((v, i) => i === pos || best - v > 1e-9);
  return { known, bits, pick: uniqueBest ? pool[pos] : undefined, best, posterior, seen, background, fixed };
}
function freeze(rows: Row[], first: boolean) {
  return rows.map((q) => {
    const pool = rows.filter((r) => r.d.day < q.d.day && (!first || r.d.when < q.d.when) && r.body.size);
    const head = predict(pool, q.head);
    // The prefix decision is fixed before inspecting new suffix vocabulary.
    const tail = predict(pool, q.tail, head);
    const action = predict(pool, q.stage, head);
    return { q, pool, head, tail, action };
  });
}
type Trial = ReturnType<typeof freeze>[number];

function actualSources(input: Input, { q, pool }: Trial) {
  const targets = new Set<Row>();
  for (const e of input.edges) {
    if (
      e.workspaceId !== input.workspace ||
      e.meeting !== q.d.id ||
      !e.id ||
      norm(e.quote).length < 6 ||
      !norm(q.d.text).includes(norm(e.quote))
    )
      continue;
    const r = pool.find((r) => r.d.id === e.prior);
    const job = r?.jobs.find((t) => t.key === e.target);
    if (!r || !job) continue;
    if (
      job.kind === 'mn.commitment' &&
      ['progresses', 'completes'].includes(e.rel) &&
      e.source === 'mn.meeting:' + q.d.id
    )
      targets.add(r);
    if (
      job.kind === 'mn.decision' &&
      ['based_on', 'reaffirms'].includes(e.rel) &&
      q.jobs.some((n) => n.kind === 'mn.decision' && n.key === e.source)
    )
      targets.add(r);
  }
  return [...targets];
}

function evaluate(input: Input, data: ReturnType<typeof prepare>, trials: Trial[], first: boolean) {
  const { families, catalog } = data;
  const active = catalog.filter((s) => s.status === 'active');
  const deny = (meeting: string, id: string) => input.deny.has(meeting + ':' + id);
  const directory = spokenDirectory(
    first ? catalog.map((s) => ({ ...s, aliases: [] })) : catalog,
    input.protectedNames,
    'project',
  );
  const origin = (row: Row) => {
    const usable = directory.parties.filter((p) => {
      const s = active.find((s) => s.id === p.s.id);
      return (
        s &&
        (!first || (s.createdAt && s.createdAt < row.d.when)) &&
        row.jobs.some((j) => p.locate(j.text) && p.locate(j.quote))
      );
    });
    if (usable.length !== 1 || deny(row.d.id, usable[0].s.id)) return;
    return usable[0].s.id;
  };
  const labels = (row: Row, kind: string, exact = false) =>
    unique(
      input.refs
        .filter(
          (r) =>
            r.kind === kind &&
            (exact ? r.meetingId === row.d.id : families.get(r.meetingId) === row.family) &&
            !deny(r.meetingId, r.scopeId) &&
            active.some((s) => s.kind === kind && s.id === r.scopeId),
        )
        .map((r) => r.scopeId),
    );
  const projects = new Map(data.rows.map((r) => [r, labels(r, 'project')]));
  const clients = new Map(data.rows.map((r) => [r, labels(r, 'client')]));
  const score = (q: Row, p: string[], out: ReturnType<typeof empty>, exact = false) => {
    const actual = exact ? labels(q, 'project', true) : projects.get(q)!;
    if (actual.length > 1 || p.length > 1) out.ambiguous++;
    else if (!actual.length || !p.length) out.unknown++;
    else if (actual[0] === p[0]) out.hit++;
    else out.conflict++;
  };
  // Evaluation only. A non-null bound_by does not prove manual review.
  // Expected hits keep the target fixed and sample an earlier family
  // with the same source-side provenance, including the actual source.
  const bucket = () => ({ pairs: 0, hit: 0, expected: 0, timely: 0 });
  const groups = () => ({ both: bucket(), neither: bucket(), mixed: bucket() });
  const provenance = { observed: groups(), stable: groups() };
  const info = new Map(
    data.rows.map((row) => {
      const ids = projects.get(row)!;
      const refs = input.refs.filter(
        (r) =>
          r.kind === 'project' &&
          families.get(r.meetingId) === row.family &&
          ids.length === 1 &&
          ids[0] === r.scopeId &&
          !deny(r.meetingId, r.scopeId),
      );
      if (!refs.length || refs.some((r) => typeof r.confirmed !== 'boolean'))
        return [row, undefined] as const;
      return [row, { id: ids[0], actor: refs.some((r) => r.confirmed), refs }] as const;
    }),
  );
  const audit = (out: ReturnType<typeof groups>, { q, pool }: Trial, prior: Row) => {
    const from = info.get(prior),
      to = info.get(q);
    if (!from || !to) return;
    const g = from.actor !== to.actor ? out.mixed : to.actor ? out.both : out.neither;
    const options = pool.filter((r) => info.get(r)?.actor === from.actor);
    g.pairs++;
    g.hit += Number(from.id === to.id);
    g.expected += options.filter((r) => info.get(r)?.id === to.id).length / options.length;
    if (
      prior.d.when < q.d.when &&
      from.refs.some((r) => r.meetingId === prior.d.id && r.boundAt && r.boundAt < q.d.when)
    )
      g.timely++;
  };
  const observed = { ...empty(), pairs: 0, found: 0, tested: 0, positive: 0 };
  const reconstructed = { ...empty(), picked: 0, tested: 0, positive: 0 };
  const stable = { ...empty(), count: 0 };
  const swap = tally(),
    projectSwap = tally();
  const automatic = { ...empty(), added: 0 };
  const coverage = first ? input.covered.first : input.covered.back;
  const forecast = { known: 0, unknown: 0, preferred: 0, fixedPositive: 0, sameProject: empty() };
  const stage = { tested: 0, positive: 0, ...empty() };
  const result = {
    forecast,
    provenance,
    stage,
    baseline: coverage.size,
    observed,
    reconstructed,
    stable,
    swap,
    projectSwap,
    automatic,
  };
  for (const trial of trials) {
    const { q, pool, head, tail } = trial;
    const gain = (r: Row) => tail.bits[pool.indexOf(r)];
    const source = head.pick;
    if (pool.length < 2) continue;
    if (source) {
      reconstructed.picked++;
      const at = pool.indexOf(source);
      forecast.known += tail.known;
      forecast.unknown += q.tail.size - tail.known;
      if (tail.fixed[at] > 1e-9) forecast.fixedPositive++;
      if (tail.pick === source) {
        forecast.preferred++;
        score(q, projects.get(source)!, forecast.sameProject);
      }
      if (trial.action.known) {
        stage.tested++;
        if (trial.action.bits[at] > 1e-9) {
          stage.positive++;
          score(q, projects.get(source)!, stage);
        }
      }
      score(q, projects.get(source)!, reconstructed);
      if (tail.known) {
        reconstructed.tested++;
        if (gain(source) > 1e-9) reconstructed.positive++;
      }
      if (head.best > 1e-9 && tail.pick === source && gain(source) > 1e-9) {
        stable.count++;
        audit(provenance.stable, trial, source);
        score(q, projects.get(source)!, stable);
        const project = origin(source);
        if (project && !coverage.has(q.d.id) && !deny(q.d.id, project)) {
          automatic.added++;
          score(q, [project], automatic, true);
        }
      }
    }
    const actual = actualSources(input, trial);
    for (const prior of actual) {
      observed.pairs++;
      audit(provenance.observed, trial, prior);
      if (prior === source) observed.found++;
      score(q, projects.get(prior)!, observed);
      if (!tail.known) continue;
      observed.tested++;
      if (gain(prior) > 1e-9) observed.positive++;
      const project = projects.get(prior)!;
      if (project.length !== 1) continue;
      const candidates = pool.filter(
        (r) =>
          !actual.includes(r) &&
          projects.get(r)!.length === 1 &&
          projects.get(r)![0] !== project[0] &&
          clients.get(r)!.some((c) => clients.get(prior)!.includes(c)),
      );
      // A hard negative shares a party with the observed source. Select it
      // using only the prefix, before checking either suffix score.
      const best = Math.max(...candidates.map((r) => head.bits[pool.indexOf(r)]));
      const tied = candidates.filter((r) => best - head.bits[pool.indexOf(r)] < 1e-9);
      if (tied.length !== 1) continue;
      const foil = tied[0];
      compare(gain(prior), gain(foil), swap);
      const target = projects.get(q)!;
      if (target.length === 1)
        compare(Number(target[0] === project[0]), Number(target[0] === projects.get(foil)![0]), projectSwap);
    }
  }
  return result;
}

export function sourceTransfer(input: Input) {
  const data = prepare(input);
  const first = freeze(data.rows, true),
    back = freeze(data.rows, false);
  return {
    total: data.families.size,
    families: data.rows.length,
    first: evaluate(input, data, first, true),
    back: evaluate(input, data, back, false),
  };
}
