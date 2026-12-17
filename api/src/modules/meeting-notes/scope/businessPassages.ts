// This index sees only visible text. Eligibility (workspace, event time,
// version, feedback holdout) is established before scoring each query.
function terms(text: string) {
  const counts = new Map<string, number>();
  const words =
    text
      .replace(/<!--[\s\S]*?(?:-->|$)/gu, ' ')
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  for (const w of words) {
    for (let j = 0; j + 3 <= w.length; j++) {
      const token = w.slice(j, j + 3);
      if (/\p{L}/u.test(token)) counts.set(token, (counts.get(token) ?? 0) + 1);
    }
  }
  return counts;
}

type Row = { id: string; score: number };
// Keep complete score tiers only. IDs never decide who gets the final slot.
function take(rows: Row[], budget: number) {
  const sorted = rows
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const boundary = sorted[budget]?.score ?? 0;
  return sorted
    .slice(0, budget)
    .filter((r) => r.score > boundary)
    .map((r) => r.id);
}
export type PassageLinks = { work: string[]; lexical: string[]; diverse: string[]; mixed: string[] };
export function passageIndex(docs: { id: string; text: string }[]) {
  const byId = new Map(docs.map((d) => [d.id, terms(d.text)]));
  const index = new Map<string, Map<string, number>>();
  const sizes = new Map<string, number>();
  for (const [id, words] of byId) {
    let size = 0;
    for (const [t, count] of words) {
      const postings = index.get(t) ?? new Map<string, number>();
      postings.set(id, count);
      size += count;
      index.set(t, postings);
    }
    sizes.set(id, size);
  }
  return (
    id: string,
    pool: string[],
    semantic: string[],
    stage: string,
    semanticScores?: ReadonlyMap<string, number>,
  ): PassageLinks => {
    const available = new Set(pool.filter((m) => m !== id && byId.has(m)));
    const query = byId.get(id);
    const mixed: string[] = [];
    const empty = { work: [], lexical: [], diverse: [], mixed };
    if (!query || !available.size) return empty;
    const length = [...available].reduce((n, m) => n + sizes.get(m)!, 0) / available.size || 1;
    const anchors = terms(stage);
    const matches = new Map<string, { t: string; weight: number }[]>();
    // BM25 statistics are fitted to this prefix only. A future meeting is
    // excluded even from document frequencies and length normalization.
    for (const t of query.keys()) {
      const local = [...index.get(t)!].filter(([m]) => available.has(m));
      if (!local.length) continue;
      const idf = Math.log((available.size + 1) / (local.length + 0.5));
      for (const [m, count] of local) {
        const norm = 0.25 + (0.75 * sizes.get(m)!) / length;
        const weight = (idf * (2.2 * count)) / (count + 1.2 * norm);
        const rows = matches.get(m) ?? [];
        rows.push({ t, weight });
        matches.set(m, rows);
      }
    }
    const score = (include: (term: string) => boolean) =>
      [...matches].map(([id, items]) => ({
        id,
        score: items.reduce((n, { t, weight }) => (include(t) ? n + weight : n), 0),
      }));
    const workRows = score((t) => anchors.has(t));
    const work = take(workRows, 3);
    const lexical = take(
      score(() => true),
      3,
    );
    const diverse: string[] = [];
    const rounds = new Map<string, number>();
    const covered = new Set<string>();
    while (diverse.length < 3) {
      const rows = score((t) => !covered.has(t));
      const best = Math.max(0, ...rows.map((r) => r.score));
      if (!best) break;
      const winners = rows
        .filter((r) => r.score === best)
        .map((r) => r.id)
        .sort();
      if (winners.length + diverse.length > 3) break;
      const round = diverse.length;
      for (const m of winners) {
        rounds.set(m, round);
        diverse.push(m);
        for (const item of matches.get(m)!) covered.add(item.t);
      }
    }
    // Reserve one place each for the whole meeting, the located work, then
    // a different part of the discussion. Refill from the same frozen ranks.
    const sources = [
      { list: semantic, tiers: semanticScores ?? new Map(semantic.map((m, i) => [m, i])) },
      { list: work, tiers: new Map(workRows.map((r) => [r.id, r.score])) },
      { list: diverse, tiers: rounds },
    ];
    for (let i = 0; i < 3; i++) {
      for (const { list, tiers } of sources) {
        const pending = list.filter((m) => available.has(m) && !mixed.includes(m));
        const tier = pending.filter((m) => tiers.get(m) === tiers.get(pending[0]));
        if (tier.length + mixed.length <= 3) mixed.push(...tier);
      }
    }
    return { work, lexical, diverse, mixed };
  };
}

// Unlabelled meetings cannot vote. Do not substitute a lower-ranked meeting
// when the original choice lacks a visible label.
export function corroborateLinks(
  links: Pick<PassageLinks, 'mixed' | 'work'>,
  sources: { meeting: string; scope: string; day: string }[],
  veto: (scope: string) => boolean,
) {
  const votes = sources.filter((s) => links.mixed.includes(s.meeting));
  if (
    new Set(votes.map((s) => s.day)).size < 2 ||
    new Set(votes.map((s) => s.meeting)).size < 2 ||
    new Set(votes.map((s) => s.scope)).size !== 1 ||
    !votes.some((s) => links.work.includes(s.meeting))
  )
    return;
  const id = votes[0].scope;
  return veto(id) ? undefined : id;
}
