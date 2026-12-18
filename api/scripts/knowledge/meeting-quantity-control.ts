import type { kernel } from '../../src/modules/meeting-notes/scope/projectResidual.js';
import type { freezeStack } from './meeting-stack.js';

type Input = Parameters<typeof freezeStack>[0];
type Row = {
  projects: { id: string; name: string }[];
  example?: { quotes: string };
};
type Span = { index: number; value: string; unit: string; words: Set<string>; masked: string; text: string };
type Pick = { index: number; score: number; named?: string };
type Winner = { best?: Pick; tied?: boolean };

// This is a retrieval experiment. Do not infer a contract or even a currency
// from an amount. Keep the spoken unit literal, without converting 万 to 元.
const measurement =
  /(?<![\d.,:+-])(\d+(?:\.\d+)?)\s*(亿元|万元|块钱|元|%|人次|人|户|家|套|单|笔|辆|张|份|间|台|吨|平方米|公里|平米|亩|件)/gu;
function spans(source: string, index: number) {
  const out: Span[] = [];
  for (const line of source.split('\n')) {
    for (const m of line.matchAll(measurement)) {
      const start = Math.max(0, m.index! - 26),
        end = m.index! + m[0].length;
      const text = line.slice(start, end + 26);
      const context = (line.slice(start, m.index) + ' ' + line.slice(end, end + 26)).replace(/\d/g, ' ');
      const words = new Set([...context.matchAll(/(?=([\p{L}]{2}))/gu)].map((x) => x[1]));
      if (words.size < 3) continue;
      const value = m[1]
        .replace(/^0+(?=\d)/, '')
        .replace(/(\.\d*?)0+$/, '$1')
        .replace(/\.$/, '');
      if (value !== '0')
        out.push({ index, value, unit: m[2], words, masked: context.replace(/\P{L}/gu, ''), text });
    }
  }
  return out;
}

function vote(w: Winner, p: Pick) {
  if (!w.best || p.score > w.best.score) {
    w.best = { ...p };
    w.tied = false;
  } else if (p.score === w.best.score) {
    if (p.index !== w.best.index) w.tied = true;
    if (p.named !== w.best.named) w.best.named = undefined;
  }
}
const unique = (w: Winner) => (w.tied ? undefined : w.best);
const counts = () => ({ retrieved: 0, same: 0, different: 0, unknown: 0 });
const metrics = () => ({
  targets: 0,
  exact: counts(),
  masked: counts(),
  paired: { total: 0, exact: 0, masked: 0, changed: 0 },
  common: { total: 0, exact: 0, masked: 0, full: 0 },
  named: { hit: 0, different: 0, unknown: 0, veto: 0 },
});

// Inputs are the earliest visible version per family from prepareGaps.
// Index all original turns, even if an earlier upload had no Stage result.
// No corpus frequencies, labels or future project names affect similarity.
export function quantityControl(
  docs: Input['docs'],
  rows: Row[],
  speech: Map<string, string>,
  spoken: ReturnType<typeof kernel>,
  first: boolean,
) {
  const cells = docs.map((d, i) => spans(speech.get(d.id) ?? '', i));
  const postings = new Map<string, Span[]>();
  for (const list of cells)
    for (const s of list)
      for (const word of s.words) {
        const key = s.unit + '|' + word;
        const bucket = postings.get(key) ?? [];
        bucket.push(s);
        postings.set(key, bucket);
      }
  const frozen = docs.map((d, i) => {
    const eligible = docs.map((s, j) => i !== j && !!s.when && (!first || s.when < d.when));
    const full: Winner = {};
    const scores = spoken.row(i);
    for (const [j, ok] of eligible.entries())
      if (ok && scores[j] > 0) vote(full, { index: j, score: scores[j] });
    const projects = rows[i].projects.map((p) => ({
      id: p.id,
      name: p.name.normalize('NFKC').trim().toLowerCase(),
    }));
    const search = (terms: Span[]) => {
      const masked: Winner = {},
        exact: Winner = {};
      for (const q of terms) {
        const overlap = new Map<Span, number>();
        for (const word of q.words)
          for (const s of postings.get(q.unit + '|' + word) ?? []) {
            if (!eligible[s.index] || q.masked === s.masked) continue;
            overlap.set(s, (overlap.get(s) ?? 0) + 1);
          }
        for (const [s, n] of overlap) {
          if (n < 2) continue;
          // Squared cosine on distinct letter bigrams. Both arms see
          // exactly the same text with every digit masked.
          const score = (n * n) / (s.words.size * q.words.size);
          vote(masked, { index: s.index, score });
          if (q.value !== s.value || score < (exact.best?.score ?? 0)) continue;
          const names = projects.filter((p) => p.name.length >= 2 && s.text.includes(p.name));
          vote(exact, { index: s.index, score, named: names.length === 1 ? names[0].id : undefined });
        }
      }
      return { has: !!terms.length, masked: unique(masked), exact: unique(exact) };
    };
    return {
      projects,
      full: unique(full),
      speech: search(cells[i]),
      stage: search(spans(rows[i].example?.quotes ?? '', i)),
    };
  });

  return (covered: ReadonlyMap<string, unknown>, refs: Input['refs'], deny: Input['deny']) => {
    const results = { speech: metrics(), stage: metrics() };
    const labels = docs.map((d) => {
      const projects = new Set(
        refs
          .filter((r) => r.meetingId === d.id && r.kind === 'project' && !deny.has(d.id + ':' + r.scopeId))
          .map((r) => r.scopeId),
      );
      return projects.size === 1 ? [...projects][0] : undefined;
    });
    for (const [i, r] of frozen.entries()) {
      if (covered.has(docs[i].id)) continue;
      const available = (j: number) => (r.projects.some((p) => p.id === labels[j]) ? labels[j] : undefined);
      const target = available(i);
      for (const mode of ['speech', 'stage'] as const) {
        const out = results[mode],
          q = r[mode];
        if (!q.has) continue;
        out.targets++;
        for (const k of ['exact', 'masked'] as const) {
          const p = q[k];
          if (!p) continue;
          out[k].retrieved++;
          const source = available(p.index);
          out[k][!target || !source ? 'unknown' : target === source ? 'same' : 'different']++;
        }
        const id = q.exact?.named;
        if (q.exact && id) {
          const veto = deny.has(docs[i].id + ':' + id) || deny.has(docs[q.exact.index].id + ':' + id);
          out.named[veto ? 'veto' : !target ? 'unknown' : target === id ? 'hit' : 'different']++;
        }
        if (!target || !q.exact || !q.masked) continue;
        const a = available(q.exact.index),
          b = available(q.masked.index);
        if (!a || !b) continue;
        out.paired.total++;
        if (a === target) out.paired.exact++;
        if (b === target) out.paired.masked++;
        if (a !== b) out.paired.changed++;
        const full = r.full && available(r.full.index);
        if (!full) continue;
        out.common.total++;
        if (a === target) out.common.exact++;
        if (b === target) out.common.masked++;
        if (full === target) out.common.full++;
      }
    }
    return results;
  };
}
