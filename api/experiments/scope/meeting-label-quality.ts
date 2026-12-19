import type { readCorrections } from './meeting-corrections.js';
import { freezeStack, type Layer } from '../../scripts/knowledge/meeting-stack.js';

type Base = Parameters<typeof freezeStack>[0];
type Input = Omit<Base, 'catalog'> & { catalog: (Base['catalog'][number] & { parentId?: string | null })[] };
type Kind = 'project' | 'client';
type Records = Awaited<ReturnType<typeof readCorrections>>;
type Weight = (target: string, source: string) => number;
type Peer = { id: string; labels: Set<string> };
type Scores = Map<string, number>;
type Picks = ReturnType<typeof freezeStack>['kept'];
const k = 7;
const increment = (scores: Scores, id: string) => scores.set(id, (scores.get(id) ?? 0) + 1);
const tally = () => ({ after: 0, before: 0, tie: 0, unavailable: 0, bothSeen: 0 });
const audit = () => ({
  vote: tally(),
  bayes: tally(),
  enriched: tally(),
  conflicts: { narrower: 0, broader: 0, related: 0, unrelated: 0 },
  review: { referenced: 0, flagged: 0, withOperator: 0, withoutReference: 0 },
});

// Train the ML-kNN count tables inside the target's fold. Rows without
// same-kind references are unlabelled and never treated as negatives.
function posterior(peers: Peer[], query: Scores, nearest: (id: string) => Peer[]) {
  const result: Scores = new Map();
  if (peers.length <= k || !query.size) return result;
  const counts = peers.flatMap((p) => {
    const near = nearest(p.id);
    return near.length === k ? [{ p, votes: frequencies(near) }] : [];
  });
  if (!counts.length) return result;
  for (const [label, n] of query) {
    let pos = 0,
      yes = 0,
      no = 0;
    for (const { p, votes } of counts) {
      const has = p.labels.has(label);
      if (has) pos++;
      if (votes.get(label) === n) has ? yes++ : no++;
    }
    if (!pos) continue;
    const neg = counts.length - pos;
    const a = ((pos + 1) * (yes + 1)) / (pos + k + 1);
    const b = ((neg + 1) * (no + 1)) / (neg + k + 1);
    result.set(label, a / (a + b));
  }
  return result;
}
function frequencies(peers: Peer[]) {
  const scores: Scores = new Map();
  for (const p of peers) for (const label of p.labels) increment(scores, label);
  return scores;
}
// One-sided hypergeometric tail. Treat as a ranking score only: neighborhoods
// are selected by similarity, and many candidate labels can be compared.
function enrichment(peers: Peer[], votes: Scores, size: number) {
  const choose = (n: number, r: number) => {
    if (r > n || r < 0) return 0;
    let ways = 1;
    for (let i = 1; i <= r; i++) ways = (ways * (n - i + 1)) / i;
    return ways;
  };
  const result: Scores = new Map();
  const totals = frequencies(peers);
  const samples = choose(peers.length, size);
  for (const [label, n] of votes) {
    const total = totals.get(label)!;
    let tail = 0;
    for (let j = n; j <= size; j++) tail += choose(total, j) * choose(peers.length - total, size - j);
    result.set(label, Math.max(0, Math.log(samples / tail)));
  }
  return result;
}
function winners(kind: Kind, scores: Scores, votes: Scores, minimum: number) {
  const rows = [...scores]
    .filter(([id, x]) => x > minimum && (votes.get(id) ?? 0) >= 2)
    .sort((a, b) => b[1] - a[1]);
  if (kind === 'client') return rows.map(([id]) => id);
  if (!rows.length || (rows[1] && Math.abs(rows[0][1] - rows[1][1]) < 1e-9)) return [];
  return [rows[0][0]];
}
function compare(
  t: ReturnType<typeof tally>,
  row: Records[number],
  scores: Scores,
  seen: Set<string>,
  available: boolean,
) {
  if (!available || !scores.size) {
    t.unavailable++;
    return;
  }
  if (seen.has(row.before) && seen.has(row.after)) t.bothSeen++;
  const diff = (scores.get(row.after) ?? 0) - (scores.get(row.before) ?? 0);
  t[Math.abs(diff) < 1e-9 ? 'tie' : diff > 0 ? 'after' : 'before']++;
}
function parentDistance(id: string, expected: string[], parents: Map<string, string>) {
  const path = (node: string) => {
    const visited = new Set<string>();
    while (parents.has(node)) {
      node = parents.get(node)!;
      if (visited.has(node)) return new Set<string>();
      visited.add(node);
    }
    return visited;
  };
  const ancestors = path(id);
  const others = expected.map(path);
  if (expected.some((x) => ancestors.has(x))) return 'narrower';
  if (others.some((a) => a.has(id))) return 'broader';
  if (others.some((a) => [...a].some((x) => ancestors.has(x)))) return 'related';
  return 'unrelated';
}

export function auditLabels(input: Input, layers: Layer[], first: boolean, weight: Weight, records: Records) {
  const { docs, active, refs, kept, guarded, score } = freezeStack(input, layers, first);
  const list = [...docs.values()].sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  const byMeeting = new Map(list.map((d) => [d.id, refs.filter((r) => r.meetingId === d.id)]));
  const parents = new Map<string, string>();
  for (const s of input.catalog) {
    if (
      s.workspace === input.workspace &&
      active.has(s.id) &&
      s.parentId &&
      active.get(s.parentId)?.kind === s.kind
    )
      parents.set(s.id, s.parentId);
  }
  // The metric uses no binding information. Filter each ordering by this
  // query's eligible donors, including when computing donor-donor counts.
  const order = new Map(
    list.map((t) => [
      t.id,
      list
        .flatMap((s) => {
          if ((s.family ?? s.id) === (t.family ?? t.id)) return [];
          const value = weight(t.id, s.id);
          return value > 0 ? [{ id: s.id, value }] : [];
        })
        .sort((a, b) => b.value - a.value),
    ]),
  );
  const review = { project: audit(), client: audit() };
  const arms: { vote: Picks; bayes: Picks; agree: Picks; enriched: Picks } = {
    vote: new Map(),
    bayes: new Map(),
    agree: new Map(),
    enriched: new Map(),
  };
  for (const target of list) {
    const id = target.id;
    const visible = (sid: string) => {
      const at = active.get(sid)?.createdAt;
      return !first || !!(target.when && at && at < target.when);
    };
    for (const kind of ['project', 'client'] as const) {
      const stats = review[kind];
      const groups = new Map<string, Peer>();
      for (const s of list) {
        const family = s.family ?? s.id;
        if (family === (target.family ?? id) || (first && (!s.when || s.when >= target.when))) continue;
        const labels = new Set(
          byMeeting
            .get(s.id)!
            .flatMap((r) =>
              r.kind === kind && visible(r.scopeId) && (!first || (r.boundAt && r.boundAt < target.when))
                ? [r.scopeId]
                : [],
            ),
        );
        if (!labels.size) continue;
        const old = groups.get(family);
        if (!old) groups.set(family, { id: s.id, labels });
        else for (const key of old.labels) if (!labels.has(key)) old.labels.delete(key);
      }
      const peers = [...groups.values()].filter((p) =>
        kind === 'project' ? p.labels.size === 1 : p.labels.size > 0,
      );
      const pool = new Map(peers.map((p) => [p.id, p]));
      const nearest = (key: string) => {
        const chosen: Peer[] = [];
        let last = 0;
        for (const item of order.get(key)!) {
          const p = pool.get(item.id);
          if (!p) continue;
          if (chosen.length === k) {
            if (last === item.value) return [];
            break;
          }
          chosen.push(p);
          last = item.value;
        }
        return chosen;
      };
      const near = nearest(id);
      const votes = frequencies(near);
      const bayes = near.length === k ? posterior(peers, votes, nearest) : new Map<string, number>();
      const enriched = enrichment(peers, votes, near.length);
      const ordinary = winners(kind, votes, votes, near.length / 2);
      const learned = winners(kind, bayes, votes, 0.5);
      const agreed = ordinary.filter((x) => learned.includes(x));
      const expected = byMeeting.get(id)!.filter((r) => r.kind === kind);
      const labels = expected.map((r) => r.scopeId);
      for (const p of kept.get(id) ?? []) {
        if (p.kind === kind && !p.novel && labels.length && !labels.includes(p.id))
          stats.conflicts[parentDistance(p.id, labels, parents)]++;
      }
      if (expected.length) stats.review.referenced++;
      if (agreed.some((x) => !labels.includes(x))) {
        if (!expected.length) stats.review.withoutReference++;
        else {
          stats.review.flagged++;
          if (expected.some((r) => r.confirmed)) stats.review.withOperator++;
        }
      }
      for (const row of records) {
        if (
          row.workspace !== input.workspace ||
          row.meeting !== id ||
          row.kind !== kind ||
          !row.at ||
          !labels.includes(row.after) ||
          labels.includes(row.before) ||
          active.get(row.before)?.kind !== kind
        )
          continue;
        const seen = new Set(peers.flatMap((p) => [...p.labels]));
        const available = visible(row.before) && visible(row.after);
        compare(stats.vote, row, votes, seen, available);
        compare(stats.bayes, row, bayes, seen, available);
        compare(stats.enriched, row, enriched, seen, available);
      }
      // Hide the target veto in the retrospective comparison above. In proposed
      // fills apply it only after choosing winners, with no runner-up promotion.
      const add = (picks: Picks, choices: string[]) => {
        if (guarded.has(id)) return;
        const valid = choices
          .filter((x) => !input.deny.has(id + ':' + x))
          .map((x) => ({ id: x, kind, novel: false }));
        if (valid.length) picks.set(id, [...(picks.get(id) ?? []), ...valid]);
      };
      add(arms.vote, ordinary);
      add(arms.bayes, learned);
      add(arms.agree, agreed);
      add(arms.enriched, winners(kind, enriched, votes, Math.log(20)));
    }
  }
  const report = (gain: Picks) => ({ gain: score(gain), total: score(new Map([...guarded, ...gain])) });
  return {
    ...review,
    vote: report(arms.vote),
    bayes: report(arms.bayes),
    agree: report(arms.agree),
    enriched: report(arms.enriched),
  };
}
