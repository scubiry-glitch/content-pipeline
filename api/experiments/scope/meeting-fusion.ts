import { sequenceReport } from './meeting-sequence.js';
import { earlyLinks } from './meeting-early-links.js';
import { shortlistReport, type Streams } from './meeting-shortlist.js';
import { auditLabels } from './meeting-label-quality.js';
import { graphReport } from './meeting-graph.js';
import { pairAudit } from './meeting-pair-audit.js';
import { neighborhoodAudit, type Neighbor } from './meeting-neighborhood.js';
import { freezeStack, type Layer } from '../../scripts/knowledge/meeting-stack.js';
import { relationSubjects } from '../../scripts/knowledge/meeting-relations.js';

type Source = Parameters<typeof relationSubjects>;
type Kind = 'project' | 'client';
type Profile = { id: string; kind: Kind; novel: false };
type Channel = 'speech' | 'stage' | 'semantic' | 'relation';
type Vote = Record<Channel, number>;
const channels: Channel[] = ['speech', 'stage', 'semantic', 'relation'];
const zero = (): Vote => ({ speech: 0, stage: 0, semantic: 0, relation: 0 });
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
function terms(parts: string[]) {
  const counts = new Map<string, number>();
  for (const text of new Set(parts.map(norm)))
    for (const word of text.match(/[\p{L}\p{N}]+/gu) ?? []) {
      for (let i = 1; i < word.length; i++) {
        const term = word.slice(i - 1, i + 1);
        counts.set(term, (counts.get(term) ?? 0) + 1);
      }
    }
  let len = 0;
  for (const [k, n] of counts) {
    const x = 1 + Math.log(n);
    counts.set(k, x);
    len += x * x;
  }
  for (const [k, x] of counts) counts.set(k, x / Math.sqrt(len));
  return counts;
}
function lexical(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size > b.size) return lexical(b, a);
  let score = 0;
  for (const [key, value] of a) score += value * (b.get(key) ?? 0);
  return score;
}
function pool(rows: number[][]) {
  if (!rows.length) return [];
  const avg = rows[0].map((_, i) => rows.reduce((s, r) => s + r[i], 0));
  const len = Math.hypot(...avg);
  return len ? avg.map((v) => v / len) : [];
}
const dot = (a: number[], b: number[]) =>
  a.length === b.length ? a.reduce((s, x, i) => s + x * b[i], 0) : 0;
const overlap = (a: Set<string>, b: Set<string>) => [...a].filter((x) => b.has(x)).length;
type Options = Map<string, Vote>;
function uniqueTop(xs: [string, number][]) {
  const [one, two] = xs.sort((a, b) => b[1] - a[1]);
  return one && one[1] - (two?.[1] ?? 0) > 1e-9 ? one[0] : undefined;
}
// Reciprocal ranks compare unlike scales. One strongest precedent per channel
// and identity prevents a large project's repeated mentions from voting twice.
function decide(all: Options) {
  const leader = (k: Channel, related = false) =>
    uniqueTop(
      [...all].flatMap(([id, v]) => (!related || v.relation > 0 ? [[id, v[k]] as [string, number]] : [])),
    );
  const order = [...all.values()];
  const ranks = [...all].map(([id, v]): [string, number] => [
    id,
    channels.reduce((sum, k) => {
      if (v[k] <= 0) return sum;
      const rank = 1 + order.filter((t) => t[k] > v[k] + 1e-9).length;
      return sum + (rank <= 3 ? 1 / rank : 0);
    }, 0),
  ]);
  const fused = uniqueTop(ranks);
  const speech = leader('speech'),
    stage = leader('stage'),
    semantic = leader('semantic');
  const gated = leader('stage', true);
  const agreed = stage && speech === stage && gated === stage ? stage : undefined;
  const support =
    fused && [stage, speech, semantic].filter((id) => id === fused).length >= 2 ? fused : undefined;
  return { speech, stage, semantic, gated, fused, agreed, support };
}

export function buildCaseIndex(
  input: Source[0],
  people: Source[1],
  facts: Source[2],
  windows: ReadonlyMap<string, number[][][]>,
  corrections: Parameters<typeof auditLabels>[4] = [],
  streams: Streams = new Map(),
  context?: Parameters<typeof sequenceReport>[6],
) {
  if (!input.workspace) throw Error('workspace required');
  const { meetings } = relationSubjects(input, people, facts);
  const cases = meetings
    .map((t) => {
      const parts = t.d.nodes.flatMap((n) =>
        n.originalAction &&
        ['mn.commitment', 'mn.decision'].includes(n.kind) &&
        n.quote &&
        norm(n.quote).length >= 6 &&
        t.body.includes(norm(n.quote))
          ? [n.quote, ...('sourceText' in n && typeof n.sourceText === 'string' ? [n.sourceText] : [])]
          : [],
      );
      const [actions = [], speech = []] = windows.get(t.d.id) ?? [];
      return {
        ...t,
        stage: terms(parts),
        spoken: terms([t.body]),
        actionVector: pool(actions),
        speechVector: pool(speech),
      };
    })
    .sort((a, b) => a.d.when.localeCompare(b.d.when) || a.d.id.localeCompare(b.d.id));
  type Case = (typeof cases)[number];
  const scores = new Map<Case, Map<Case, Vote>>();
  for (const t of cases) scores.set(t, new Map());
  function similarity(t: Case, s: Case) {
    let v = scores.get(t)!.get(s);
    if (!v) {
      const vectors = [dot(t.actionVector, s.actionVector), dot(t.speechVector, s.speechVector)].filter(
        (x) => x > 0,
      );
      v = {
        stage: lexical(t.stage, s.stage),
        speech: lexical(t.spoken, s.spoken),
        semantic: vectors.reduce((sum, x) => sum + x, 0) / (vectors.length || 1),
        relation: 0,
      };
      scores.get(t)!.set(s, v);
      scores.get(s)!.set(t, v);
    }
    return v;
  }
  return function replay(layers: Layer[], first: boolean) {
    const { score, guarded, kept, refs, active, admitted } = freezeStack(input, layers, first);
    const byId = new Map(cases.map((t) => [t.d.id, t]));
    const sample = { ...input, docs: cases.map((t) => ({ ...t.d, family: t.family })) };
    const weight = (target: string, source: string) => {
      const t = byId.get(target)!,
        s = byId.get(source)!;
      if (!t.body || !s.body) return 0;
      const { speech, stage, semantic } = similarity(t, s);
      if (!speech && !stage) return 0;
      const present = (m: Case) =>
        first ? new Set(m.persons.filter((p) => p.at && p.at < t.d.when).map((p) => p.person)) : m.roster;
      const shared =
        Math.max(overlap(present(t), present(s)), overlap(t.actors, s.actors)) + overlap(t.orgs, s.orgs);
      return ((speech + stage + semantic) / 3) ** 3 * (1 + Math.min(shared, 2) * 0.35);
    };
    const graph = graphReport(sample, layers, first, weight);
    const quality = auditLabels(sample, layers, first, weight, corrections);
    const trial = context
      ? sequenceReport(sample, layers, first, weight, corrections, streams, context)
      : undefined;
    const { baseline: shortlist, ...sequence } = trial ?? {
      baseline: shortlistReport(sample, layers, first, weight, corrections, streams),
    };
    const seedLayers = admitted.filter((_, i) => ['base', 'execution', 'named'].includes(layers[i].name));
    const seeds = new Map(
      cases.map(({ d }) => [d.id, seedLayers.flatMap((l) => l.get(d.id) ?? []).filter((t) => !t.novel)]),
    );
    const labels = new Map(cases.map(({ d }) => [d.id, refs.filter((r) => r.meetingId === d.id)]));
    const accepted = new Map<string, Map<string, Profile[]>>();
    const stableResults = new Map<string, Map<string, Profile[]>>();
    const businessResults = new Map<string, Map<string, Profile[]>>();
    function experiment(mode: 'intrinsic' | 'history' | 'mixed') {
      const pairs = pairAudit(input.deny);
      const audit = neighborhoodAudit(input.deny);
      const maps = {
        speech: new Map<string, Profile[]>(),
        stage: new Map<string, Profile[]>(),
        semantic: new Map<string, Profile[]>(),
        gated: new Map<string, Profile[]>(),
        fused: new Map<string, Profile[]>(),
        agreed: new Map<string, Profile[]>(),
        support: new Map<string, Profile[]>(),
      };
      const stable = new Map<string, Profile[]>();
      const business = new Map<string, Profile[]>();
      const empty = () => ({ covered: 0, competing: 0, retrieved: 0, missed: 0, unknown: 0 });
      const reach = () => ({ available: empty(), related: empty() });
      const result = { project: reach(), client: reach() };
      const pools: { meeting: string; kind: Kind; options: Options }[] = [];
      for (const t of cases) {
        const target = t.d;
        if (!t.body || (first && !target.when)) continue;
        const present = (m: Case) =>
          new Set(m.persons.filter((p) => !first || (p.at && p.at < target.when)).map((p) => p.person));
        const persons = present(t);
        for (const kind of ['project', 'client'] as const) {
          const byFamily = new Map<string, { id: string; source: Case } | null>();
          for (const s of cases) {
            if (s.family === t.family || !s.d.when || !s.body || (first && s.d.when >= target.when)) continue;
            const feedback =
              mode === 'intrinsic'
                ? []
                : labels
                    .get(s.d.id)!
                    .filter((r) => r.kind === kind && r.boundAt && (!first || r.boundAt < target.when));
            const ids = new Set(
              feedback.length || mode === 'history'
                ? feedback.map((r) => r.scopeId)
                : seeds
                    .get(s.d.id)!
                    .filter((p) => p.kind === kind)
                    .map((p) => p.id),
            );
            if (!ids.size) continue;
            const [id] = ids;
            const prior = byFamily.get(s.family);
            if (ids.size !== 1 || prior === null || (prior && prior.id !== id)) byFamily.set(s.family, null);
            else if (!prior) byFamily.set(s.family, { source: s, id });
          }
          const neighbors: (Neighbor & { source: string })[] = [];
          const options: Options = new Map();
          const halves: Options[] = [new Map(), new Map()];
          const next = new Map<string, number>();
          for (const donor of byFamily.values()) {
            if (!donor) continue;
            const { source: s, id } = donor;
            const created = active.get(id)?.createdAt;
            if (first && (!created || created >= target.when)) continue;
            const match = similarity(t, s);
            const priorPeople = present(s);
            const relation =
              Math.max(overlap(persons, priorPeople), overlap(t.actors, s.actors)) + overlap(t.orgs, s.orgs);
            const shared = (prefix: string, a: Set<string>, b: Set<string>) =>
              [...a].filter((k) => b.has(k)).map((k) => prefix + k);
            neighbors.push({
              source: s.d.id,
              id,
              speech: match.speech,
              stage: match.stage,
              semantic: match.semantic,
              groups: [
                ...shared('attendee:', persons, priorPeople),
                ...shared('actor:', t.actors, s.actors),
                ...shared('org:', t.orgs, s.orgs),
              ],
            });
            // Stratify by identity before splitting. Related versions already
            // count as one source. A singleton only occurs in one half.
            const half = next.get(id) ?? next.size % 2;
            next.set(id, 1 - half);
            for (const bucket of [options, halves[half]]) {
              const vote = bucket.get(id) ?? zero();
              for (const k of channels) vote[k] = Math.max(vote[k], k === 'relation' ? relation : match[k]);
              bucket.set(id, vote);
            }
          }
          pairs.observe(target.id, kind, neighbors);
          audit.predict(target.id, kind, neighbors);
          pools.push({ meeting: target.id, kind, options });
          const winners = decide(options);
          const id = winners.support;
          if (id && !input.deny.has(target.id + ':' + id)) {
            const save = (bucket: typeof stable) =>
              bucket.set(target.id, [...(bucket.get(target.id) ?? []), { id, kind, novel: false }]);
            if (halves.every((h) => h.size >= 2 && decide(h).support === id)) save(stable);
            const independent = admitted
              .flatMap((layer) => layer.get(target.id) ?? [])
              .filter((p) => p.kind === kind);
            if (
              independent.some((p) => p.id === id) &&
              (kind === 'client' || independent.every((p) => p.id === id))
            )
              save(business);
          }
          for (const key of Object.keys(maps) as (keyof typeof maps)[]) {
            const id = winners[key];
            if (!id || input.deny.has(target.id + ':' + id)) continue;
            maps[key].set(target.id, [...(maps[key].get(target.id) ?? []), { kind, id, novel: false }]);
          }
        }
      }
      // Target labels only grade frozen predictions. Availability includes cases
      // where a project has a donor but no matching Stage evidence.
      for (const { meeting, kind, options } of pools) {
        const expected = labels.get(meeting)!.filter((t) => t.kind === kind);
        for (const key of ['available', 'related'] as const) {
          const bucket = result[kind][key];
          const ids = [...options]
            .filter(
              ([id, v]) => !input.deny.has(meeting + ':' + id) && (key === 'available' || v.relation > 0),
            )
            .map(([id]) => id);
          if (ids.length) bucket.covered++;
          if (ids.length > 1) bucket.competing++;
          if (!expected.length) bucket.unknown++;
          else if (expected.some((t) => ids.includes(t.scopeId))) bucket.retrieved++;
          else bucket.missed++;
        }
      }
      const fill = (choices: typeof maps.agreed, baseline: typeof guarded) =>
        new Map([...choices].filter(([id]) => !baseline.has(id)));
      accepted.set(mode, maps.support);
      stableResults.set(mode, stable);
      businessResults.set(mode, business);
      const added = fill(maps.agreed, guarded);
      const extra = fill(maps.support, guarded);
      const conservative = new Map([...guarded, ...added]);
      const cascade = new Map([...conservative, ...fill(maps.support, conservative)]);
      return {
        ...result,
        pairs: pairs.report(score, guarded, new Map([...maps.support, ...maps.agreed])),
        review: audit.report(score, guarded, new Map([...maps.support, ...maps.agreed])),
        stable: score(stable),
        stableGain: score(fill(stable, guarded)),
        business: score(business),
        businessGain: score(fill(business, guarded)),
        speech: score(maps.speech),
        stage: score(maps.stage),
        semantic: score(maps.semantic),
        gated: score(maps.gated),
        fused: score(maps.fused),
        agreed: score(maps.agreed),
        support: score(maps.support),
        added: score(added),
        combined: score(conservative),
        extra: score(extra),
        cascade: score(cascade),
        expandedGain: score(fill(maps.support, kept)),
      };
    }
    const intrinsic = experiment('intrinsic'),
      history = experiment('history'),
      mixed = experiment('mixed');
    const common = new Map<string, Profile[]>();
    for (const [m, picks] of accepted.get('history')!) {
      const matching = picks.filter((p) =>
        accepted
          .get('intrinsic')!
          .get(m)
          ?.some((v) => v.id === p.id),
      );
      if (matching.length) common.set(m, matching);
    }
    const conservative = new Map(guarded);
    const step = (rows: typeof common) => {
      const gain = new Map([...rows].filter(([id]) => !conservative.has(id)));
      for (const [id, picks] of gain) conservative.set(id, picks);
      return score(gain);
    };
    const confirmed = step(businessResults.get('history')!);
    const repeated = step(stableResults.get('history')!);
    const cross = step(common);
    const fallback = step(businessResults.get('intrinsic')!);
    return {
      intrinsic,
      history,
      mixed,
      graph,
      quality,
      shortlist,
      sequence,
      early: first ? earlyLinks(sample, weight) : undefined,
      consensus: score(common),
      gains: { confirmed, repeated, cross, fallback },
      selective: score(conservative),
    };
  };
}
