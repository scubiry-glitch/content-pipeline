import { createHash } from 'node:crypto';
import type { readCorrections } from './meeting-corrections.js';
import { fitRelevance } from './meeting-selector.js';
import { fitPairs } from './meeting-ranking.js';
import { freezeStack, type Layer } from '../../scripts/knowledge/meeting-stack.js';

type Input = Parameters<typeof freezeStack>[0];
type Records = Awaited<ReturnType<typeof readCorrections>>;
type Kind = 'project' | 'client';
type Doc = Input['docs'][number];
type Route = { id: string; score: number; similarity: number };
export type Streams = ReadonlyMap<string, Route[][]>;
type Rank = { id: string; score: number };
type Candidate = Rank & { x: number[]; directory: number; history: number };
type Picks = ReturnType<typeof freezeStack>['guarded'];
type Source = { d: Doc; ids: string[] };
export type Reranking = {
  features?: (target: string, sources: Source[]) => (id: string) => number[];
  observe: (meeting: string, kind: Kind, one: boolean, five: boolean) => void;
};
const family = (d: Doc) => d.family || d.id;
const fold = (d: Doc) => createHash('sha256').update(family(d)).digest().readUInt32BE(0) % 5;
const order = (a: Rank, b: Rank) => b.score - a.score;
const counts = () => ({ one: 0, five: 0 });
const summary = () => ({
  referenced: 0,
  eligible: 0,
  wide: 0,
  trained: 0,
  directory: counts(),
  history: counts(),
  combined: counts(),
  ranked: counts(),
  corrected: { cases: 0, eligible: 0, five: 0, top: 0, both: 0, won: 0, lost: 0, control: 0, swapped: 0 },
});
const same = (a: number, b: number) => Math.abs(a - b) < 1e-9;
// Omit a whole boundary tie. A tied first place can still count for recall at five.
function top<T extends Rank>(rows: T[], n: number) {
  return rows.slice(0, n).filter((t) => !rows[n] || !same(t.score, rows[n].score));
}
function positions(list: Route[]) {
  const sorted = list.slice().sort(order);
  const map = new Map<string, number[]>();
  let rank = 1;
  for (const [i, t] of sorted.entries()) {
    if (i && !same(sorted[i - 1].score, t.score)) rank = i + 1;
    map.set(t.id, [1 / rank, t.score - t.similarity, t.score - sorted[0].score]);
  }
  return map;
}
function candidates(lanes: Route[][], sources: Source[], weight: (s: string) => number) {
  const columns = lanes.map(positions);
  const history = new Map<string, number[]>();
  for (const s of sources) {
    const v = weight(s.d.id);
    if (!(v > 0)) continue;
    for (const id of s.ids) {
      const current = history.get(id) ?? [];
      current.push(v);
      history.set(id, current);
    }
  }
  const best = [...history]
    .map(([id, values]) => {
      values.sort((a, b) => b - a);
      return { id, score: values[0], similarity: values[0] };
    })
    .sort(order);
  const prior = positions(best);
  const all = new Set([...columns, prior].flatMap((m) => [...m.keys()]));
  const options: Candidate[] = [];
  for (const id of all) {
    const raw = columns.map((c) => c.get(id) ?? [0, 0, 0]);
    const directory = raw[2][0] + (raw[0][0] + raw[1][0]) / 2;
    const h = history.get(id) ?? [];
    const support = prior.get(id)?.[0] ?? 0;
    const x = [
      ...raw.flat(),
      support,
      h[0] ?? 0,
      h[1] ?? 0,
      Math.log1p(h.length),
      Number(support > 0 && directory > 0),
    ];
    options.push({ id, x, directory, history: support, score: directory + support });
  }
  const by = (key: 'directory' | 'history') =>
    options.flatMap((t) => (t[key] ? [{ id: t.id, score: t[key] }] : [])).sort(order);
  return { directory: by('directory'), history: by('history'), combined: top(options.sort(order), 5) };
}
type Lists = ReturnType<typeof candidates>;
type Training = { diff: number[]; mass: number };
function hardPairs(lists: Lists, labels: string[]) {
  const yes = lists.combined.filter((t) => labels.includes(t.id));
  const no = lists.combined.filter((t) => !labels.includes(t.id));
  return yes.flatMap((a) =>
    no.map((b) => ({ diff: a.x.map((v, i) => v - b.x[i]), mass: 1 / (yes.length * no.length) })),
  );
}
function rerank(lists: Lists, w: number[]) {
  if (!w.length) return lists.combined;
  return lists.combined.map((t) => ({ ...t, score: t.x.reduce((s, v, i) => s + v * w[i], 0) })).sort(order);
}
function grade(rows: Rank[], expected: string[], result: ReturnType<typeof counts>) {
  if (top(rows, 1).some((t) => expected.includes(t.id))) result.one++;
  if (top(rows, 5).some((t) => expected.includes(t.id))) result.five++;
}
function checkChanges(
  result: ReturnType<typeof summary>['corrected'],
  changes: Records,
  expected: string[],
  available: (id: string) => boolean,
  ranked: Rank[],
  swaps: (string | undefined)[],
) {
  for (const row of changes) {
    if (!row.at || !expected.includes(row.after) || expected.includes(row.before)) continue;
    result.cases++;
    if (!available(row.before) || !available(row.after)) continue;
    result.eligible++;
    if (ranked.some((t) => t.id === row.after)) result.five++;
    if (top(ranked, 1)[0]?.id === row.after) result.top++;
    const before = ranked.find((r) => r.id === row.before),
      after = ranked.find((r) => r.id === row.after);
    if (before && after) {
      result.both++;
      if (!same(before.score, after.score)) result[after.score > before.score ? 'won' : 'lost']++;
    }
    if (swaps.length) {
      result.control++;
      result.swapped += swaps.filter((id) => id === row.after).length / swaps.length;
    }
  }
}

export function shortlistReport(
  input: Input,
  layers: Layer[],
  first: boolean,
  weight: (t: string, s: string) => number,
  records: Records,
  streams: Streams,
  extension?: Reranking,
) {
  const { docs, refs, active, guarded, score } = freezeStack(input, layers, first);
  const list = [...docs.values()].sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  const byMeeting = new Map(list.map((d) => [d.id, refs.filter((r) => r.meetingId === d.id)]));
  const visible = (d: Doc, id: string) => {
    const s = active.get(id);
    return !!s && (!first || !!(d.when && s.createdAt && s.createdAt < d.when));
  };
  const stats = { project: summary(), client: summary() };
  const trial: Picks = new Map(),
    base: Picks = new Map(),
    agree: Picks = new Map();
  const choices = new Map<string, (Rank & { kind: Kind })[]>();
  const hit = new Map<string, Set<'one' | 'five'>>();
  const folds = new Map(list.map((d) => [d.id, fold(d)]));
  for (const kind of ['project', 'client'] as const) {
    const report = stats[kind];
    const labels = (d: Doc) => byMeeting.get(d.id)!.filter((r) => r.kind === kind);
    for (let block = 0; block < 5; block++) {
      const targets = list.filter((d) => folds.get(d.id) === block);
      if (!targets.length) continue;
      // Hold out the complete test fold, including when computing features for
      // training rows. A training row additionally omits all its own versions.
      const train = list.filter((d) => folds.get(d.id) !== block && labels(d).length);
      const history = (target: Doc) => {
        const groups = new Map<string, Source | null>();
        for (const d of train) {
          const key = family(d);
          if (family(target) === key || (first && (!d.when || d.when >= target.when))) continue;
          const ids = [
            ...new Set(
              labels(d)
                .filter(
                  (r) => visible(target, r.scopeId) && (!first || (r.boundAt && r.boundAt < target.when)),
                )
                .map((r) => r.scopeId),
            ),
          ].sort();
          if (!ids.length) continue;
          const older = groups.get(key);
          if (older === null) continue;
          if (
            (kind === 'project' && ids.length !== 1) ||
            (older && JSON.stringify(ids) !== JSON.stringify(older.ids))
          )
            groups.set(key, null);
          else if (!older) groups.set(key, { d, ids });
        }
        return [...groups.values()].filter((s): s is Source => !!s);
      };
      const cache = new Map<string, Lists>();
      function retrieve(d: Doc) {
        if (!cache.has(d.id)) {
          const raw = streams.get(d.id);
          const lanes = [0, 1, 2].map((i) =>
            (raw?.[i] ?? []).filter(
              (t) => active.get(t.id)?.kind === kind && visible(d, t.id) && t.score > 0,
            ),
          );
          const sources = history(d);
          const lists = candidates(lanes, sources, (s) => weight(d.id, s));
          // Extra evidence can reorder only the frozen five. It never sees
          // a target label or records held out from this retrieval fold.
          const extra = extension?.features?.(d.id, sources);
          if (extra) for (const c of lists.combined) c.x.push(...extra(c.id));
          cache.set(d.id, lists);
        }
        return cache.get(d.id)!;
      }
      const fits = new Map<string, { w: number[]; point: number[] }>();
      for (const target of targets) {
        const id = target.id,
          sources = history(target);
        const key = JSON.stringify(sources.map((s) => [s.d.id, s.ids]));
        if (!fits.has(key)) {
          const examples: Training[] = [];
          const outcomes: Parameters<typeof fitRelevance>[0] = [];
          let families = 0;
          for (const s of sources) {
            const lists = retrieve(s.d);
            const pairs = hardPairs(lists, s.ids);
            // Include all-miss lists too. No label for this kind means no
            // training example. Each independent source has unit mass.
            for (const candidate of lists.combined)
              outcomes.push({
                x: [1, ...candidate.x],
                y: Number(s.ids.includes(candidate.id)),
                mass: 1 / lists.combined.length,
              });
            if (pairs.length) {
              families++;
              examples.push(...pairs);
            }
          }
          fits.set(
            key,
            families >= 5 ? { w: fitPairs(examples), point: fitRelevance(outcomes) } : { w: [], point: [] },
          );
        }
        const { w, point } = fits.get(key)!;
        if (w.length) report.trained++;
        const lists = retrieve(target);
        const ranked = rerank(lists, w);
        if (point.length) {
          const options = choices.get(id) ?? [];
          for (const c of lists.combined)
            options.push({ id: c.id, kind, score: c.x.reduce((v, x, i) => v + x * point[i + 1], point[0]) });
          choices.set(id, options);
        }
        const leader = top(ranked, 1)[0]?.id;
        const original = top(lists.combined, 1)[0]?.id;
        const add = (p: Picks, x?: string) => {
          if (x && !input.deny.has(id + ':' + x))
            p.set(id, [...(p.get(id) ?? []), { id: x, kind, novel: false }]);
        };
        add(trial, leader);
        add(base, original);
        if (
          leader &&
          w.length &&
          !guarded.has(id) &&
          leader === original &&
          leader === top(lists.directory, 1)[0]?.id &&
          leader === top(lists.history, 1)[0]?.id
        )
          add(agree, leader);
        // The target references and corrections are used only after freezing predictions.
        const expected = labels(target).map((t) => t.scopeId);
        if (expected.length) report.referenced++;
        if (expected.some((x) => visible(target, x))) {
          report.eligible++;
          if ([...active.values()].filter((s) => s.kind === kind && visible(target, s.id)).length > 5)
            report.wide++;
        }
        for (const k of ['directory', 'history', 'combined'] as const) grade(lists[k], expected, report[k]);
        grade(ranked, expected, report.ranked);
        extension?.observe(
          id,
          kind,
          !!leader && expected.includes(leader),
          ranked.some((t) => expected.includes(t.id)),
        );
        const marks = hit.get(id) ?? new Set<'one' | 'five'>();
        if (leader && expected.includes(leader)) marks.add('one');
        if (ranked.some((t) => expected.includes(t.id))) marks.add('five');
        hit.set(id, marks);
        const changes = records.filter(
          (r) =>
            r.workspace === input.workspace &&
            r.meeting === id &&
            r.kind === kind &&
            active.get(r.before)?.kind === kind,
        );
        if (changes.length) {
          const swaps = new Map<string, string | undefined>();
          for (const d of targets) {
            const group = family(d);
            if (group === family(target) || swaps.has(group) || (first && (!d.when || d.when >= target.when)))
              continue;
            swaps.set(group, top(rerank(retrieve(d), w), 1)[0]?.id);
          }
          checkChanges(report.corrected, changes, expected, (x) => visible(target, x), ranked, [
            ...swaps.values(),
          ]);
        }
      }
    }
  }
  const any = { referenced: 0, eligible: 0, ...counts() };
  for (const d of list) {
    const rows = byMeeting.get(d.id)!;
    if (rows.length) any.referenced++;
    if (rows.some((r) => visible(d, r.scopeId))) any.eligible++;
    if (hit.get(d.id)?.has('one')) any.one++;
    if (hit.get(d.id)?.has('five')) any.five++;
  }
  // Compare absolute relevance across kinds. Veto only the frozen winner.
  const all: Picks = new Map(),
    strong: Picks = new Map(),
    gain: Picks = new Map();
  for (const [meeting, options] of choices) {
    const winner = top(options.sort(order), 1)[0];
    if (!winner || input.deny.has(meeting + ':' + winner.id)) continue;
    const pick = [{ id: winner.id, kind: winner.kind, novel: false }];
    all.set(meeting, pick);
    if (winner.score >= 0) {
      strong.set(meeting, pick);
      if (!guarded.has(meeting)) gain.set(meeting, pick);
    }
  }
  return {
    ...stats,
    select: {
      all: score(all),
      strong: score(strong),
      gain: score(gain),
      total: score(new Map([...guarded, ...gain])),
    },
    any,
    baseline: score(base),
    trial: score(trial),
    gain: score(agree),
    total: score(new Map([...guarded, ...agree])),
  };
}
