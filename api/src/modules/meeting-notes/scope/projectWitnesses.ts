import { buildStage0 } from '../runs/staged/stage0.js';
import { activityLocator, activityText, visibleActivityTurns } from './activityTurns.js';
import { speechParts, type readActionAnchors } from './actionSources.js';
import { meetingFamilies } from './scopeDiscovery.js';
import type { BusinessNode } from './projectFacts.js';
import type { BusinessScope } from './businessScope.js';

type Doc = {
  workspace: string;
  id: string;
  family?: string;
  when: string;
  day: string;
  text: string;
  nodes: BusinessNode[];
};
export type WitnessInput = {
  workspace: string;
  docs: Doc[];
  catalog: (BusinessScope & { workspace: string; createdAt?: string })[];
  deny: ReadonlySet<string>;
  refs: { meetingId: string; scopeId: string; kind: string; boundAt?: string; confirmed?: boolean }[];
  anchors: (Awaited<ReturnType<typeof readActionAnchors>>[number] & {
    // When available, the run determines if the current action still represents its original version.
    verifiedAt?: { first?: string; back?: string };
  })[];
  finished: ReadonlyMap<string, string>;
};

const date = (s: string) =>
  !!s && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
// Sparse binary cosine. No dictionary fitted to later meetings, no repeated
// phrases giving extra votes, and no project labels in the retrieval index.
function features(text: string) {
  const result = new Set<string>();
  for (const word of text
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{Script=Han}a-z0-9]+/gu) ?? [])
    for (let n = 2; n <= 4; n++)
      for (let i = 0; i + n <= word.length; i++) {
        const term = word.slice(i, i + n);
        if (!/^\d+$/.test(term)) result.add(term);
      }
  return result;
}
function index(docs: Doc[]) {
  const postings = new Map<string, number[]>(),
    sizes: number[] = [];
  const score = (terms: Set<string>) => {
    const hits = new Float64Array(docs.length);
    for (const t of terms) for (const j of postings.get(t) ?? []) hits[j]++;
    return hits.map((n, j) => n / Math.sqrt(terms.size * sizes[j] || 1));
  };
  const bodies = docs.map((d, i) => {
    const terms = features(activityText(d.text).slice(0, 16384));
    sizes.push(terms.size);
    for (const t of terms) {
      const list = postings.get(t) ?? [];
      list.push(i);
      postings.set(t, list);
    }
    return terms;
  });
  const similarities = bodies.map(score);
  return { similarities, query: (s: string) => score(features(s)) };
}

export function witnessStatements(d: Doc, input: WitnessInput, limit?: string) {
  if (!input.workspace || input.workspace !== d.workspace || !d.when) return;
  const evidence = input.anchors.filter((a) => {
    const at = a.verifiedAt ? (limit ? a.verifiedAt.first : a.verifiedAt.back) : a.at;
    return a.workspace === input.workspace && a.meeting === d.id && at && at >= d.when && (!limit || at <= limit);
  });
  if (!evidence.length) return;
  const locate = activityLocator(d.text);
  const turns = visibleActivityTurns(d.text, buildStage0({ content: d.text }).turns);
  const byNumber = new Map(turns.map((t) => [t.n, t]));
  const selected = new Map<number, Set<string>>();
  const compact = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
  const decisions = new Set<number>(),
    commitments = new Set<number>();
  for (const n of d.nodes) {
    if (!n.key || !n.originalAction || !n.quote || !n.sourceText?.trim() || !n.key.startsWith(n.kind + ':'))
      continue;
    if (n.kind !== 'mn.decision' && n.kind !== 'mn.commitment') continue;
    const found = new Set<number>();
    for (const a of evidence) {
      if (a.key !== n.key) continue;
      const hit = locate(n.quote, a.turns);
      if (hit) found.add(hit.turn);
    }
    if (found.size !== 1) continue;
    const [turn] = found;
    const source = byNumber.get(turn);
    if (!source) continue;
    // Never lend a neighbouring voice's project name to the quoted action.
    const needle = compact(n.quote);
    const parts = speechParts(source).filter((part) => compact(part).includes(needle));
    if (parts.length !== 1) continue;
    const passages = selected.get(turn) ?? new Set<string>();
    passages.add(parts[0]);
    selected.set(turn, passages);
    (n.kind === 'mn.decision' ? decisions : commitments).add(turn);
  }
  if (!decisions.size && !commitments.size) return;
  // If the same utterance states both, it is not two independent observations.
  const part = (test: (i: number) => boolean) =>
    turns
      .filter((t) => test(t.n))
      .map((t) => (selected.has(t.n) ? [...selected.get(t.n)!].join('\n') : t.text))
      .join('\n')
      .slice(0, 16384);
  return {
    decision: part((i) => decisions.has(i) && !commitments.has(i)),
    commitment: part((i) => commitments.has(i) && !decisions.has(i)),
    remaining: part((i) => !decisions.has(i) && !commitments.has(i)),
  };
}

export function projectWitnesses(input: WitnessInput, first: boolean) {
  return witnessIndex(input)(first);
}

export function witnessIndex(input: WitnessInput) {
  const ws = input.workspace;
  if (!ws) throw Error('workspace required');
  const docs = input.docs.filter((d) => d.workspace === ws && d.id && d.when);
  if (new Set(docs.map((d) => d.id)).size !== docs.length) throw Error('duplicate meeting');
  const family = meetingFamilies(
    docs.map((d) => ({ ...d, text: activityText(d.text) })),
    new Map(docs.map((d) => [d.id, d.family ?? d.id])),
  );
  const families = docs.map((d) => family.get(d.id)!);
  const catalog = new Map(
    input.catalog
      .filter((s) => s.workspace === ws && s.kind === 'project' && s.status === 'active')
      .map((s) => [s.id, s]),
  );
  const { similarities, query } = index(docs);
  const indices = docs.map((_, i) => i);
  // Only the offline audit may relax label timing. The candidate pool, source
  // order and statement cutoff remain identical to the first-arrival run.
  return (first: boolean | 'laterLabels') =>
    docs.flatMap((d, i) => {
      const limit = input.finished.get(d.id);
      if (first && (!limit || limit < d.when)) return [];
      const pool = indices.filter((j) => families[j] !== families[i] && (!first || docs[j].when < d.when));
      const nearest = (values: Float64Array) => {
        let max = 0,
          winner: number | undefined;
        for (const j of pool) {
          if (values[j] > max) {
            max = values[j];
            winner = j;
          } else if (values[j] === max && winner !== undefined) winner = undefined;
        }
        // Veto instead of promoting a weaker runner-up after a likely duplicate.
        if (
          winner === undefined ||
          !date(d.day) ||
          !date(docs[winner].day) ||
          d.day === docs[winner].day ||
          similarities[i][winner] >= 0.65
        )
          return;
        return winner;
      };
      const speech = witnessStatements(d, input, first ? limit : undefined);
      const raw = similarities[i],
        withheld = speech ? query(speech.remaining) : undefined;
      const body = nearest(raw),
        rest = withheld && nearest(withheld);
      const decision = speech?.decision ? nearest(query(speech.decision)) : undefined;
      const commitment = speech?.commitment ? nearest(query(speech.commitment)) : undefined;

      // Freeze all source choices first. A missing, disputed or withdrawn label
      // never changes the chosen source. Exclude every version of the target.
      const label = (j?: number) => {
        if (j === undefined) return;
        const peers = new Set(pool.filter((h) => families[h] === families[j]).map((h) => docs[h].id));
        const labels = new Set(
          input.refs
            .filter(
              (r) =>
                r.kind === 'project' &&
                peers.has(r.meetingId) &&
                (first !== true || (r.boundAt && r.boundAt < d.when)),
            )
            .map((r) => r.scopeId),
        );
        if (
          labels.size !== 1 ||
          !input.refs.some(
            (r) =>
              r.kind === 'project' &&
              r.meetingId === docs[j].id &&
              (first !== true || (r.boundAt && r.boundAt >= docs[j].when && r.boundAt < d.when)),
          )
        )
          return;
        const [p] = labels,
          s = catalog.get(p);
        if (
          !s ||
          (first === true && (!s.createdAt || s.createdAt >= d.when)) ||
          input.deny.has(d.id + ':' + p) ||
          [...peers].some((id) => input.deny.has(id + ':' + p))
        )
          return;
        return p;
      };
      const dec = label(decision),
        task = label(commitment);
      const separate = (a: number, b: number) =>
        families[a] !== families[b] && docs[a].day !== docs[b].day && similarities[a][b] < 0.65;
      const pair =
        decision !== undefined && commitment !== undefined && separate(decision, commitment) && dec === task
          ? dec
          : undefined;
      const peers = [decision, commitment].filter((h): h is number => h !== undefined);
      function examine(j: number | undefined, values: Float64Array) {
        if (j === undefined) return {};
        const project = label(j);
        if (!project) return {};
        const reverse = pool.every((h) => families[h] === families[j] || similarities[j][h] < values[j]);

        const agreement = dec === project || task === project;
        const independent = peers.some((h) => separate(h, j) && label(h) === project);
        const conflict = [dec, task].some((s) => s && s !== project);
        return {
          project,
          reverse: reverse ? project : undefined,
          paired: agreement ? project : undefined,
          independent: independent && !conflict ? project : undefined,
          reciprocal: reverse && independent && !conflict ? project : undefined,
        };
      }
      const evidence = examine(body, raw),
        split = withheld ? examine(rest, withheld) : {};
      const distinct = rest !== undefined && peers.some((h) => separate(h, rest));
      return [
        {
          meeting: d.id,
          staged: !!(speech?.decision || speech?.commitment),
          distinct,
          comparable:
            distinct &&
            !!split.project &&
            peers.some((h) => rest !== undefined && separate(h, rest) && !!label(h)),
          three:
            pair && rest !== undefined && split.independent === pair && peers.every((h) => separate(h, rest))
              ? pair
              : undefined,
          body: evidence.project,
          decision: dec,
          commitment: task,
          both: pair,
          reverse: evidence.reverse,
          paired: evidence.paired,
          independent: evidence.independent,
          reciprocal: evidence.reciprocal,
          split: split.independent,
          splitReciprocal: split.reciprocal,
          stable:
            rest === body && split.reciprocal && split.reciprocal === evidence.reciprocal
              ? split.reciprocal
              : undefined,
        },
      ];
    });
}
