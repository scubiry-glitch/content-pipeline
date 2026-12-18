import { normalizeNodeText } from '../nodeIdentity.js';

type Target = { id: string; text: string };
export type ReportMatch = {
  turns: number[];
  windows: { n: number; offset: number }[];
  strength: number;
  ambiguous: boolean;
};
const grams = (text: string) => {
  const chars = Array.from(normalizeNodeText(text));
  return new Set(chars.slice(1).map((c, i) => chars[i] + c));
};

// Index the small visible pool once. A hit must occur within one passage of
// one utterance. Repeating boilerplate many times cannot increase its score.
export function reportEvidence(turns: readonly { text: string }[], pool: Target[]) {
  const index = new Map<string, string[]>();
  const sets = new Map<string, Set<string>>();
  for (const c of pool) {
    if (sets.has(c.id)) continue;
    const terms = grams(c.text.slice(0, 400));
    sets.set(c.id, terms);
    for (const term of terms) {
      if (!index.has(term)) index.set(term, []);
      index.get(term)!.push(c.id);
    }
  }
  const weight = (term: string) => 1 + Math.log((sets.size + 1) / (1 + (index.get(term)?.length ?? 0)));
  const totals = new Map([...sets].map(([id, terms]) => [id, [...terms].reduce((s, t) => s + weight(t), 0)]));
  type Hit = { n: number; offset: number; value: number; ambiguous: boolean };
  const hits = new Map<string, Map<number, Hit>>();
  if (!index.size) return new Map<string, ReportMatch>();
  for (let i = 0; i < turns.length; i++) {
    const text = turns[i].text;
    for (let offset = 0; offset < text.length; offset += 64) {
      const evidence = new Map<string, Set<string>>();
      for (const term of grams(text.slice(offset, offset + 96))) {
        for (const id of index.get(term) ?? []) {
          if (!evidence.has(id)) evidence.set(id, new Set());
          evidence.get(id)!.add(term);
        }
      }
      for (const [id, matched] of evidence) {
        if (matched.size < 3) continue;
        const support = [...matched].reduce((s, t) => s + weight(t), 0);
        const coverage = support / totals.get(id)!;
        if (coverage < 0.16 || (matched.size === 3 && coverage < 0.35)) continue;
        // If the entire evidence also describes a competing delivery, neither
        // the prompt limit nor the more recent date can resolve that ambiguity.
        const first = matched.values().next().value!;
        const ambiguous = index
          .get(first)!
          .some((other) => other !== id && [...matched].every((t) => sets.get(other)!.has(t)));
        const value = Math.sqrt(coverage * Math.min(1, matched.size / 9));
        if (!hits.has(id)) hits.set(id, new Map());
        const group = hits.get(id)!;
        if ((group.get(i)?.value ?? 0) < value) group.set(i, { n: i + 1, offset, value, ambiguous });
      }
      if (offset + 96 >= text.length) break;
    }
  }
  const out = new Map<string, ReportMatch>();
  for (const [id, group] of hits) {
    const ranked = [...group.values()].sort((a, b) => b.value - a.value || a.n - b.n);
    out.set(id, {
      turns: ranked.slice(0, 3).map((h) => h.n),
      windows: ranked.slice(0, 3).map(({ n, offset }) => ({ n, offset })),
      strength: ranked[0].value,
      ambiguous: ranked[0].ambiguous,
    });
  }
  return out;
}
