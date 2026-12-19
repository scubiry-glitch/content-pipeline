import { groundedTerms } from '../../src/modules/meeting-notes/runs/staged/factSpans.js';
import { eligibleSubject } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { generic } from '../../src/modules/meeting-notes/scope/scopeEvidence.js';
import { veto } from '../../src/modules/meeting-notes/scope/projectProof.js';
import type { Teams } from './meeting-team-control.js';
import type { freezeStack } from './meeting-stack.js';

type Input = Parameters<typeof freezeStack>[0];
type Kind = 'project' | 'client';
type Example = {
  id: string;
  when: string;
  at: string;
  speech: string;
  status?: string;
  archived?: { turn: number; terms: string[] }[];
  work: { turn: number; object: string; quote: string }[];
};
type Row = { example?: Example };
type Terms = Set<string>;
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const words = new Intl.Segmenter('zh', { granularity: 'word' });
const grade = () => ({ hit: 0, different: 0, unknown: 0, veto: 0 });
const metrics = () => ({
  speech: grade(),
  stage: grade(),
  agree: grade(),
  unnamed: grade(),
  popular: grade(),
  distinct: grade(),
  matched: grade(),
  spokenName: grade(),
});
type Votes = Partial<Record<keyof ReturnType<typeof metrics>, string>>;

function winner(scores: Map<string, number>) {
  const [a, b] = [...scores].sort((a, b) => b[1] - a[1]);
  return a && a[1] > 0 && (!b || a[1] - b[1] > 1e-9) ? a[0] : undefined;
}

// A feature is useful if it recurs in independently named meetings more
// often than the name would predict by itself. Count documents, not tokens.
// Score the surprise of that concentration against the empirical name prior.
function predict(
  terms: Terms,
  labels: Map<number, string>,
  counts: Map<string, number>,
  postings: Map<string, number[]>,
  masked: (t: string) => boolean,
) {
  const scores = new Map<string, number>();
  for (const term of terms) {
    const sources = postings.get(term);
    if (!sources || sources.length < 2 || masked(term)) continue;
    const hist = new Map<string, number>();
    let n = 0;
    for (const i of sources) {
      const id = labels.get(i);
      if (!id) continue;
      n++;
      hist.set(id, (hist.get(id) ?? 0) + 1);
    }
    for (const [id, hits] of hist) {
      if (hits < 2) continue;
      const p = counts.get(id)! / labels.size,
        q = hits / n;
      if (q <= p) continue;
      const gain = hits * Math.log(q / p) + (hits < n ? (n - hits) * Math.log((1 - q) / (1 - p)) : 0);
      scores.set(id, (scores.get(id) ?? 0) + gain);
    }
  }
  return scores;
}

// Each row was already reduced to a single dated meeting per family. Only
// the source's spoken names serve as weak labels. Keep explicit feedback
// out of the training set, the query vocabulary and the competing baseline.
export function languageInduction(
  workspace: string,
  rows: Row[],
  catalog: Input['catalog'],
  first: boolean,
  turns: ReadonlyMap<string, { n: number; text: string }[]>,
  teams?: Teams,
) {
  const entries = catalog.filter((s) => s.workspace === workspace).map((s) => ({ ...s, key: norm(s.name) }));
  const samples = rows.flatMap(({ example: q }) => {
    if (!q) return [];
    const stage = new Set<string>(),
      used = new Set<number>();
    const ground = (turn: number, statement: string, quote: string) => {
      used.add(turn);
      for (const w of groundedTerms(statement, quote)) stage.add(w);
    };
    for (const f of q.work) ground(f.turn, f.object, f.quote);
    for (const a of teams?.grounded?.[first ? 'first' : 'back'].get(q.id) ?? [])
      if (a.at === q.at) ground(a.turn, a.statement, a.quote);
    const byTurn = new Map<number, Terms>();
    const speech = new Set<string>(),
      all = new Set<string>();
    for (const t of turns.get(q.id) ?? []) {
      for (const line of norm(t.text).split(/[。!?;\n]/)) {
        if (veto.test(line)) continue;
        for (const { segment: w, isWordLike } of words.segment(line)) {
          if (!isWordLike || w.length < 2 || !/[\p{L}]/u.test(w)) continue;
          all.add(w);
          if (!used.has(t.n)) {
            speech.add(w);
            if (q.archived?.length) {
              if (!byTurn.has(t.n)) byTurn.set(t.n, new Set());
              byTurn.get(t.n)!.add(w);
            }
          }
        }
      }
    }
    // Reject even a positive mention when another passage withdraws it.
    const positive = new Set(
      entries
        .filter((s) => eligibleSubject(s.key, q.speech) && !generic.test(s.key))
        .filter((s) => !q.speech.split(/[。!?;\n]/).some((p) => p.includes(s.key) && veto.test(p)))
        .map((s) => s.id),
    );
    return [{ ...q, byTurn, all, other: speech, stage, positive }];
  });
  const postings = new Map<string, number[]>();
  samples.forEach((s, i) => {
    for (const t of s.all) {
      const docs = postings.get(t) ?? [];
      docs.push(i);
      postings.set(t, docs);
    }
  });
  const picks = samples.map((q, i) => {
    const available = entries.filter((s) => !first || (s.createdAt && s.createdAt < q.when));
    const names = available.map((s) => s.key).filter((n) => n.length >= 2);
    const cache = new Map<string, boolean>();
    const masked = (t: string) => {
      if (!cache.has(t))
        cache.set(
          t,
          names.some((n) => t.includes(n) || n.includes(t)),
        );
      return cache.get(t)!;
    };
    function fit(kind: Kind) {
      const menu = available.filter((s) => s.kind === kind);
      function single(s: typeof q) {
        const marked = menu.filter((m) => s.positive.has(m.id));
        if (marked.length === 1 && marked[0].status === 'active') return marked[0].id;
      }
      const spokenName = single(q);
      const counts = new Map<string, number>(),
        labels = new Map<number, string>();
      samples.forEach((s, j) => {
        if (i === j || (first && s.at >= q.when)) return;
        const id = single(s);
        if (!id) return;
        labels.set(j, id);
        counts.set(id, (counts.get(id) ?? 0) + 1);
      });
      const score = (terms: Terms) =>
        counts.size < 2 ? new Map<string, number>() : predict(terms, labels, counts, postings, masked);
      const otherScores = score(q.other),
        stageScores = score(q.stage);
      const speech = winner(otherScores),
        stage = winner(stageScores);
      const agree = speech && speech === stage ? speech : undefined;
      const implicit = !menu.some((s) => s.key && q.speech.includes(s.key));
      const unnamed = implicit ? agree : undefined;
      const clean =
        agree && winner(predict(q.other, labels, counts, postings, (t) => masked(t) || q.stage.has(t)));
      const popular = unnamed ? winner(counts) : undefined;
      const votes: Votes = {
        speech,
        stage,
        agree,
        unnamed,
        popular,
        matched: popular ? unnamed : undefined,
        distinct: clean === agree ? agree : undefined,
        spokenName,
      };
      const active = new Set(menu.filter((s) => s.status === 'active').map((s) => s.id));
      return { votes, implicit, active, counts, otherScores, stageScores };
    }
    return { meeting: q.id, project: fit('project'), client: fit('client') };
  });
  const score = (frozen: ReadonlyMap<string, unknown>, refs: Input['refs'], deny: Input['deny']) => {
    const pool = () => ({
      reference: 0,
      available: 0,
      seen: 0,
      repeated: 0,
      speech: 0,
      stage: 0,
      both: 0,
      selected: 0,
    });
    const out = { project: metrics(), client: metrics(), pool: { project: pool(), client: pool() } };
    for (const row of picks) {
      if (frozen.has(row.meeting)) continue;
      for (const kind of ['project', 'client'] as const) {
        const truth = refs.filter((r) => r.kind === kind && r.meetingId === row.meeting);
        // Audit feasibility after prediction. Compare each reference separately
        // so two different parties cannot jointly satisfy the two views.
        const { votes, implicit, active, counts, otherScores, stageScores } = row[kind];
        const reach = out.pool[kind];
        if (implicit)
          for (const id of new Set(truth.map((r) => r.scopeId))) {
            reach.reference++;
            if (!active.has(id)) continue;
            reach.available++;
            if (!counts.has(id)) continue;
            reach.seen++;
            if (counts.get(id)! < 2) continue;
            reach.repeated++;
            if (otherScores.has(id)) reach.speech++;
            if (stageScores.has(id)) reach.stage++;
            if (otherScores.has(id) && stageScores.has(id)) reach.both++;
            if (votes.agree === id) reach.selected++;
          }
        for (const arm of Object.keys(out[kind]) as (keyof Votes)[]) {
          const id = votes[arm];
          if (!id) continue;
          out[kind][arm][
            deny.has(row.meeting + ':' + id)
              ? 'veto'
              : !truth.length
                ? 'unknown'
                : truth.some((r) => r.scopeId === id)
                  ? 'hit'
                  : 'different'
          ]++;
        }
      }
    }
    return out;
  };
  return { score, samples, entries };
}

// Pair the same first-run meetings using the same first-run cutoffs. Swap
// only the available reading, never a family, label or ingestion timestamp.
// Neither of these retrospective arms feeds the initial or backfill votes.
type Study = ReturnType<typeof languageInduction>;
export function namingComparison(first: Study, back: Study) {
  const latest = new Map(back.samples.map((s) => [s.id, s]));
  const retained = first.samples.map((s) => {
    const after = latest.get(s.id);
    if (!s.archived?.length || !after || after.at <= s.at) return s;
    const stage = new Set(s.stage);
    const turns = new Set<number>();
    for (const f of s.archived) {
      turns.add(f.turn);
      for (const w of f.terms) stage.add(w);
    }
    const other = new Set<string>();
    for (const [n, tokens] of s.byTurn) if (!turns.has(n)) for (const w of tokens) other.add(w);
    return { ...s, stage, other };
  });
  const recent = first.samples.map((s) => {
    const after = latest.get(s.id);
    return after && after.at > s.at
      ? { ...s, status: after.status, stage: after.stage, other: after.other }
      : s;
  });
  const original = prepareLaterNaming(retained, first.entries);
  const control = prepareLaterNaming(recent, first.entries);
  return (frozen: ReadonlyMap<string, unknown>, refs: Input['refs'], deny: Input['deny']) => ({
    laterNaming: original(frozen, refs, deny),
    reanalysis: control(frozen, refs, deny),
  });
}

function prepareLaterNaming(
  samples: (Example & { stage: Terms; other: Terms; positive: Terms })[],
  entries: (Input['catalog'][number] & { key: string })[],
) {
  const names = entries.map((e) => e.key).filter((n) => n.length >= 2);
  const masked = new Map<string, boolean>();
  const keep = (word: string) => {
    if (!masked.has(word))
      masked.set(
        word,
        names.some((n) => n.includes(word) || word.includes(n)),
      );
    return !masked.get(word);
  };
  const features = samples.map((q) => ({
    ...q,
    work: [...q.stage],
    context: [...q.other].filter((w) => !q.stage.has(w) && keep(w)),
  }));
  const reach = () => ({
    reference: 0,
    named: 0,
    available: 0,
    targetWork: 0,
    source: 0,
    missingStored: 0,
    unproven: 0,
    both: 0,
    raw: 0,
    work: 0,
    corroborated: 0,
  });
  function prepare(kind: Kind) {
    const menu = entries.filter((e) => e.kind === kind);
    const directory = new Map(menu.map((e) => [e.id, e]));
    const sources = features.flatMap((s) => {
      const marked = menu.filter((e) => s.positive.has(e.id));
      if (marked.length !== 1 || marked[0].status !== 'active') return [];
      return [{ s, entry: marked[0] }];
    });
    const queries = features
      .filter((q) => !menu.some((e) => e.key && q.speech.includes(e.key)))
      .map((q) => {
        const named = new Set<string>(),
          available = new Set<string>(),
          source = new Set<string>(),
          both = new Set<string>(),
          raw = new Set<string>(),
          work = new Set<string>();
        const linked = new Map<string, number>();
        for (const { s, entry } of sources) {
          if (s.when <= q.at) continue;
          const id = entry.id;
          named.add(id);
          if (!entry.createdAt || entry.createdAt >= s.when) continue;
          available.add(id);
          if (!s.stage.size) continue;
          source.add(id);
          if (!q.stage.size) continue;
          both.add(id);
          const shared = q.work.filter((t) => s.stage.has(t));
          if (!shared.length) continue;
          raw.add(id);
          if (!shared.some(keep)) continue;
          work.add(id);
          if (!q.context.some((t) => s.other.has(t) && !s.stage.has(t))) continue;
          linked.set(id, (linked.get(id) ?? 0) + 1);
        }
        const choice = linked.size === 1 ? [...linked][0] : undefined;
        return {
          id: q.id,
          when: q.when,
          at: q.at,
          named,
          available,
          source,
          hasWork: q.stage.size > 0,
          status: q.status,
          both,
          raw,
          work,
          linked,
          choice,
        };
      });
    return (frozen: ReadonlyMap<string, unknown>, refs: Input['refs'], deny: Input['deny']) => {
      const out = {
        blank: 0,
        conflicts: 0,
        existing: reach(),
        createdLater: reach(),
        uncertain: reach(),
        consensus: grade(),
        repeated: grade(),
      };
      for (const q of queries) {
        if (frozen.has(q.id)) continue;
        out.blank++;
        const truth = new Set(
          refs.filter((r) => r.meetingId === q.id && r.kind === kind).map((r) => r.scopeId),
        );
        for (const id of truth) {
          const at = directory.get(id)?.createdAt;
          const r = at && at < q.when ? out.existing : at && at > q.at ? out.createdLater : out.uncertain;
          r.reference++;
          if (q.available.has(id)) {
            if (q.hasWork) r.targetWork++;
            else if (q.status === 'missingStored' || q.status === 'unproven') r[q.status]++;
          }
          for (const key of ['named', 'available', 'source', 'both', 'raw', 'work'] as const)
            if (q[key].has(id)) r[key]++;
          if (q.linked.has(id)) r.corroborated++;
        }
        if (q.linked.size > 1) out.conflicts++;
        if (!q.choice) continue;
        const [id, count] = q.choice;
        const key = deny.has(q.id + ':' + id)
          ? 'veto'
          : !truth.size
            ? 'unknown'
            : truth.has(id)
              ? 'hit'
              : 'different';
        out.consensus[key]++;
        if (count > 1) out.repeated[key]++;
      }
      return out;
    };
  }
  const project = prepare('project'),
    client = prepare('client');
  return (frozen: ReadonlyMap<string, unknown>, refs: Input['refs'], deny: Input['deny']) => ({
    project: project(frozen, refs, deny),
    client: client(frozen, refs, deny),
  });
}
