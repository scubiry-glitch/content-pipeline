import { pairReach } from './meeting-attribution.js';
import { learnOrder } from './meeting-ranking.js';
import {
  indexSubjectCases,
  reviewSubjectCases,
  type Review,
} from '../../src/modules/meeting-notes/scope/subjectCases.js';
import { stageStatements } from '../../src/modules/meeting-notes/scope/attribution.js';
import { spokenDirectory } from '../../src/modules/meeting-notes/scope/spokenParties.js';
import type { BusinessMeeting, BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';

type Doc = BusinessMeeting & { workspace: string };
type Ref = { meetingId: string; scopeId: string; kind: string; boundAt?: string; confirmed?: boolean };
type Encode = (texts: string[]) => Promise<number[][][]>;
const norm = (t: string) => t.normalize('NFKC').toLowerCase().trim();

export function intersect(passes: string[][], wider = passes, deep = passes) {
  if (passes.length !== 3) throw Error('expected three views');
  const lists = passes.map((pass) => [...new Set(pass)].slice(0, 3));
  const pool = [...new Set(lists.flat())];
  const tops = lists.flatMap((l) => l.slice(0, 1));
  const majority = pool.filter((s) => tops.filter((t) => t === s).length >= 2);
  const unanimous = majority.filter((s) => tops.length === 3 && tops.every((t) => t === s));
  const split = unanimous.length ? [] : majority;
  const shared = pool.filter((s) => lists.every((l) => l.includes(s)));
  const commonOnly = !majority.length && shared.length === 1 ? shared : [];
  return {
    objective: lists[0].slice(0, 1),
    execution: lists[1].slice(0, 1),
    raw: lists[2].slice(0, 1),
    supportedRaw: lists[2].slice(0, 1).filter((id) => lists[0].includes(id) || lists[1].includes(id)),
    doubleRaw: lists[2].slice(0, 1).filter((id) => lists[0].includes(id) && lists[1].includes(id)),
    overruled: majority.filter((id) => lists[2].length && lists[2][0] !== id),
    displaced: lists[2].slice(0, 1).filter((id) => majority.length && majority[0] !== id),
    unanimous,
    split,
    majority,
    commonOnly,
    combined: [...majority, ...commonOnly],
    pool,
    five: [...new Set(wider.flatMap((t) => t.slice(0, 5)))],
    eight: [...new Set(deep.flatMap((t) => t.slice(0, 8)))],
  };
}
type Route = { id: string; score: number; similarity: number };

const unique = (ids: string[]) => [...new Set(ids)];
function top(rows: Route[], n: number) {
  if (rows[0]?.score === rows[1]?.score) return [];
  return rows
    .slice(0, n)
    .filter((t) => t.score !== rows[n]?.score)
    .map((t) => t.id);
}
function alternatives(rankings: Route[][], eligible: Set<string>, arrival?: Review, back?: Review) {
  const base = rankings.map((list) => list.filter((r) => eligible.has(r.id)));
  const take = (rows: Route[][], n: number) => rows.map((list) => top(list, n));
  const old = intersect(take(base, 3), take(base, 5), take(base, 8));
  const full = intersect(take(rankings, 3), take(rankings, 5), take(rankings, 8));
  function assess(review?: Review) {
    const veto = new Set(review?.veto);
    const history = review?.ranked ?? [];
    const cases = history
      .slice(0, 3)
      .filter((t) => t.score !== history[3]?.score)
      .map((t) => t.scope);
    const retrieved = unique([...full.pool, ...cases]);
    const expanded = retrieved.filter((s) => !veto.has(s));
    // A corroborated company can displace a popular guess. Otherwise compare
    // score differences against each view's own leader. Goal and action share
    // one vote as both come from the same Stage analysis.
    const contest = expanded
      .flatMap((id) => {
        const margins = rankings.map((list) => {
          const item = list.find((t) => t.id === id);
          return item ? item.score - list[0].score : undefined;
        });
        if (margins.every((v) => v === undefined)) return [];
        const raw = margins[2] ?? (rankings[2].length ? -1 : 0);
        const summary = margins.slice(0, 2).filter((v): v is number => v !== undefined);
        const work = history.find((t) => t.scope === id);
        const evidence = work ? Math.min(1, work.score / (history[0]?.score || 1)) : 0;
        const score =
          raw + (summary.length ? summary.reduce((a, b) => a + b, 0) / summary.length : 0) + 0.1 * evidence;
        return [{ id, score }];
      })
      .sort((a, b) => b.score - a.score);
    const accepted = review?.accepted ? [review.accepted.scope] : [];
    const leader = accepted.length
      ? accepted
      : contest[0]?.score === contest[1]?.score
        ? []
        : [contest[0].id];
    return { expanded, accepted, leader, cases, retrieved };
  }
  const first = assess(arrival),
    cold = assess(back);
  return {
    ...old,
    catalogPool: full.pool,
    catalogEight: full.eight,
    catalogRaw: full.raw,
    retrieved: first.retrieved,
    retrievedBack: cold.retrieved,
    single: [] as string[],
    singleBack: [] as string[],
    learned: [] as string[],
    operator: [] as string[],
    learnedPool: [] as string[],
    learnedUnion: [] as string[],
    reviewed: first.accepted,
    reviewedBack: cold.accepted,
    history: first.cases,
    historyBack: cold.cases,
    expanded: first.expanded,
    expandedBack: cold.expanded,
    contest: first.leader,
    contestBack: cold.leader,
  };
}
type Rule = keyof ReturnType<typeof alternatives>;

function views(d: Doc) {
  const heading = norm(d.title);
  const target = [heading, ...d.goals.map(norm)].filter(Boolean);
  const actions = d.nodes.flatMap((n) =>
    n.key && n.sourceText && ['mn.decision', 'mn.commitment'].includes(n.kind) ? [norm(n.sourceText)] : [],
  );
  const utterances = stageStatements(d);
  return [target, actions, utterances].map((lines) => [...new Set(lines)].filter(Boolean));
}

export async function nominate(
  ws: string,
  input: Doc[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  protectedNames: string[],
  encode: Encode,
) {
  const docs = input.filter((d) => ws && d.workspace === ws);
  const index = indexSubjectCases(ws, docs, catalog, deny, protectedNames);
  const first = reviewSubjectCases(index, true),
    cold = reviewSubjectCases(index, false);
  const subjects = (['project', 'client'] as const)
    .flatMap((k) => spokenDirectory(catalog, protectedNames, k).parties)
    .filter((t) => t.s.status === 'active');
  const eligible = new Set(subjects.map((t) => t.s.id));
  const labels = [
    ...subjects,
    ...catalog
      .filter((s) => s.status === 'active' && !eligible.has(s.id))
      .map((s) => ({ s, locate: (_line: string) => undefined })),
  ];
  const contents = docs.map(views);
  const texts = [
    ...labels.map(({ s }) => [s.name, ...(s.aliases ?? []), s.description ?? ''].join(' ')),
    ...contents.flatMap((rows) => rows.map((sentences) => sentences.join('。'))),
  ];
  const vectors = await encode(texts);
  if (texts.length !== vectors.length) throw Error('three-pass input mismatch');
  const features = {
    project: new Map<string, { scope: string; features: number[] }[]>(),
    client: new Map<string, { scope: string; features: number[] }[]>(),
  };
  const blind = new Map<string, Route[][]>();
  const decisions = docs.map((d, i) => {
    // Only the offline shortlist audit can see scores before the target veto.
    const streams: Route[][] = [[], [], []];
    blind.set(d.id, streams);
    const strength = new Map<string, number>();
    function rank(kind: BusinessScope['kind']) {
      const rankings = contents[i].map((lines, v) => {
        const parts = vectors[labels.length + 3 * i + v];
        if (!lines.length || !parts.length) return [];
        const sorted = labels
          .flatMap(({ s, locate }, j) => {
            if (s.kind !== kind) return [];
            const label = vectors[j][0];
            if (!label?.length || parts.some((p) => p.length !== label.length)) return [];
            const matches = lines.filter((t) => locate(t));
            if (matches.some((t) => /不参与|不涉及|不属于|不归属|仅提及|无关|举例|备选/.test(t))) return [];
            const similarity =
              parts.reduce((sum, p) => sum + p.reduce((x, y, k) => x + y * label[k], 0), 0) / parts.length;
            const score = similarity + 0.1 * Math.log2(1 + matches.length);
            return score > 0 && Number.isFinite(score) ? [{ id: s.id, score, similarity }] : [];
          })
          .sort((a, b) => b.score - a.score);
        streams[v].push(...sorted);
        return sorted.filter((r) => !deny.has(d.id + ':' + r.id));
      });
      const arrival = first.get(d.id)?.[kind];
      const decision = alternatives(rankings, eligible, arrival, cold.get(d.id)?.[kind]);
      for (const id of unique([...decision.contest, ...decision.contestBack])) {
        // Relative lead within a type keeps the two catalog sizes comparable.
        const margins = rankings.map((list) => {
          const winner = list.find((r) => r.id === id);
          if (!winner) return 0;
          return winner.score - (list.find((r) => r.id !== id)?.score ?? 0);
        });
        strength.set(id, margins[2] + (margins[0] + margins[1]) / 2);
      }
      const signals = unique(rankings.flatMap((list) => list.map((t) => t.id)))
        .filter((id) => !arrival?.veto.includes(id))
        .map((scope) => {
          const work = arrival?.ranked.find((t) => t.scope === scope);
          const attributes = rankings.flatMap((list) => {
            const entry = list.find((t) => t.id === scope);
            if (!entry) return [0, 0, 0, 0];
            const place = 1 + list.filter((t) => t.score > entry.score).length;
            const mean = list.reduce((v, t) => v + t.similarity, 0) / list.length;
            return [
              1 / place,
              entry.score - entry.similarity,
              entry.similarity - mean,
              entry.score - list[0].score,
            ];
          });
          return {
            scope,
            features: [
              ...attributes,
              Number(!!work),
              Math.log1p(work?.direct ?? 0),
              Math.log1p(work?.independent ?? 0),
            ],
          };
        });
      features[kind].set(d.id, signals);
      return decision;
    }
    const project = rank('project'),
      client = rank('client');
    for (const [single, contest, verified] of [
      ['single', 'contest', 'reviewed'],
      ['singleBack', 'contestBack', 'reviewedBack'],
    ] as const) {
      const p = strength.get(project[contest][0]) ?? 0;
      const c = strength.get(client[contest][0]) ?? 0;
      if (client[verified].length) client[single] = client[verified];
      else if (p > c && p > 0) project[single] = project[contest];
      else if (c > p && c > 0) client[single] = client[contest];
    }
    return { d, project, client };
  });
  // Pool existing action and speech windows in memory for offline case retrieval.
  const windows = new Map(
    docs.map((d, i) => [d.id, vectors.slice(labels.length + 3 * i + 1, labels.length + 3 * i + 3)]),
  );
  return { decisions, labels, eligible, docs, features, windows, blind };
}

// Each pass sees only one stream and the same directory. The encoder batches
// independent inputs, never concatenates different views or prior choices.
export async function comparePasses(
  ws: string,
  input: Doc[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  protectedNames: string[],
  refs: Ref[],
  holdout: string[],
  encode: Encode,
  excluded: string[] = holdout,
) {
  const { decisions, labels, eligible, docs, features } = await nominate(
    ws,
    input,
    catalog,
    deny,
    protectedNames,
    encode,
  );
  const mask = new Set([...holdout, ...excluded]);
  for (const kind of ['project', 'client'] as const) {
    const rows = decisions.map(({ d, ...votes }) => ({
      id: d.id,
      workspace: d.workspace,
      when: d.when,
      family: d.family || d.id,
      print: d.text,
      signals: features[kind].get(d.id)!,
      fallback: votes[kind].contest,
    }));
    const recorded = learnOrder(ws, kind, rows, refs, mask, deny);
    const operator = learnOrder(ws, kind, rows, refs, mask, deny, true);
    for (const entry of decisions) {
      const vote = entry[kind];
      const learned = recorded.get(entry.d.id)!;
      vote.learned = learned.pick;
      vote.operator = operator.get(entry.d.id)!.pick;
      vote.learnedPool = learned.pool;
      vote.learnedUnion = unique([...vote.retrieved, ...learned.pool]);
    }
  }
  function audit(sample: typeof decisions) {
    const majorityHits = new Set<string>();
    const disputes = new Set<string>();
    const keys = new Set(
      refs.filter((r) => !deny.has(r.meetingId + ':' + r.scopeId)).map((r) => r.meetingId + ':' + r.scopeId),
    );
    for (const entry of sample)
      for (const kind of ['project', 'client'] as const) {
        if (entry[kind].majority.some((id) => keys.has(entry.d.id + ':' + id))) majorityHits.add(entry.d.id);
        if (entry[kind].overruled.length) disputes.add(entry.d.id);
      }
    const scores = (rule: Rule) => {
      const reachable = new Set<string>(),
        disputeHits = new Set<string>();
      const scopeIDs = rule in intersect([[], [], []]) ? eligible : new Set(labels.map((l) => l.s.id));
      const selected = new Set<string>(),
        hit = new Set<string>(),
        conflict = new Set<string>(),
        known = new Set<string>(),
        families = new Set<string>();
      function compare(kind: BusinessScope['kind']) {
        const counts = { candidates: 0, offered: 0, hit: 0, different: 0, unknown: 0, total: 0 };
        for (const entry of sample) {
          const d = entry.d;
          const actual = refs.filter(
            (r) => r.kind === kind && r.meetingId === d.id && !deny.has(d.id + ':' + r.scopeId),
          );
          if (actual.length) {
            counts.total++;
            known.add(d.id);
            if (actual.some((r) => scopeIDs.has(r.scopeId))) reachable.add(d.id);
          }
          const proposed = entry[kind][rule];
          if (!proposed.length) continue;
          selected.add(d.id);
          families.add(d.family || d.id);
          counts.offered++;
          counts.candidates += proposed.length;
          if (!actual.length) counts.unknown++;
          else if (actual.some((t) => proposed.includes(t.scopeId))) {
            counts.hit++;
            hit.add(d.id);
            if (entry[kind].overruled.length) disputeHits.add(d.id);
          } else {
            counts.different++;
            conflict.add(d.id);
          }
        }
        return counts;
      }
      const project = compare('project'),
        client = compare('client');
      const retained = [...hit].filter((id) => majorityHits.has(id)).length;
      return {
        project,
        client,
        total: sample.length,
        known: known.size,
        inaccessible: known.size - reachable.size,
        offered: selected.size,
        families: families.size,
        hit: hit.size,
        conflicting: conflict.size,
        againstMajority: {
          retained,
          gained: hit.size - retained,
          lost: majorityHits.size - retained,
          disputed: disputes.size,
          disputeHits: disputeHits.size,
        },
        cleanHits: [...hit].filter((id) => !conflict.has(id)).length,
        unknown: [...selected].filter((id) => !known.has(id)).length,
      };
    };
    return Object.fromEntries(
      (Object.keys(alternatives([[], [], []], eligible)) as Rule[]).map((rule) => [rule, scores(rule)]),
    ) as Record<Rule, ReturnType<typeof scores>>;
  }
  const reach = pairReach(
    ws,
    decisions.map(({ d, project, client }) => ({
      ...d,
      candidates: [...project.catalogPool, ...client.catalogPool],
    })),
    catalog,
    deny,
    protectedNames,
    refs,
  );
  return { reach, all: audit(decisions), holdout: audit(decisions.filter((t) => holdout.includes(t.d.id))) };
}
