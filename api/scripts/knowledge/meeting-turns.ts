import type { BusinessMeeting } from '../../src/modules/meeting-notes/scope/businessScope.js';
import {
  sourceLocator,
  type readActionAnchors,
} from '../../src/modules/meeting-notes/scope/actionSources.js';
import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
function grams(s: string) {
  const chars = Array.from(s);
  const out = new Set<string>();
  for (let i = 1; i < chars.length; i++) {
    const gram = chars[i - 1] + chars[i];
    if (/^[\p{L}\p{N}]{2}$/u.test(gram) && /\p{L}/u.test(gram)) out.add(gram);
  }
  return [...out];
}

// This retriever never receives a quote, a scope, an owner or a turn hint.
// A candidate is a pointer to verify, never a replacement for original evidence.
function turnIndex(text: string) {
  const lookup = new Map<string, number[]>();
  const turns = buildStage0({ content: text }).turns;
  const bodies = new Map<number, string>();
  for (const t of turns) {
    const body = norm(t.text.replace(/<!--[\s\S]*?-->/g, ''));
    bodies.set(t.n, body);
    for (const key of grams(body)) {
      const ids = lookup.get(key) ?? [];
      ids.push(t.n);
      lookup.set(key, ids);
    }
  }
  function excerpt(id: number, parts: string[]) {
    const chars = Array.from(bodies.get(id)!);
    if (chars.length <= 180) return chars.join('');
    const cues = new Set(parts);
    let best = -1,
      start = 0,
      count = 0;
    const hits = chars.map((c, i) => Number(cues.has(c + chars[i + 1])));
    for (let i = 0; i < chars.length - 1; i++) {
      count += hits[i] - (i >= 179 ? hits[i - 179] : 0);
      if (count > best) {
        best = count;
        start = Math.max(0, i - 178);
      }
    }
    return chars.slice(start, start + 180).join('');
  }
  return (action: string) => {
    const scores = new Map<number, number>();
    const parts = grams(norm(action));
    let max = 0;
    for (const g of parts) {
      const ids = lookup.get(g) ?? [];
      const value = Math.log(1 + (turns.length + 1) / (ids.length + 1));
      max += value;
      for (const id of ids) scores.set(id, (scores.get(id) ?? 0) + value);
    }
    const [winner, other] = [...scores].sort((a, b) => b[1] - a[1]);
    if (!winner || winner[1] === (other?.[1] ?? 0)) return;
    const [id, top] = winner;
    const ratio = top / max,
      margin = (top - (other?.[1] ?? 0)) / max;
    const matches = parts.filter((g) => lookup.get(g)?.includes(id)).length;
    const strict = matches >= 4 && ratio >= 0.5 && margin >= 0.2;
    const chars = Array.from(norm(action));
    let phrase = false;
    // A local verbatim phrase must also be unique to this turn. Intersect
    // postings first so long transcripts are not scanned for every word.
    for (let i = 0; strict && i + 6 <= chars.length; i++) {
      const part = chars.slice(i, i + 6).join('');
      if (!/^[\p{L}\p{N}]{6}$/u.test(part) || !bodies.get(id)?.includes(part)) continue;
      const keys = grams(part);
      const peers = keys.map((k) => lookup.get(k) ?? []).sort((x, y) => x.length - y.length)[0];
      if (!peers || peers.some((t) => t !== id && bodies.get(t)?.includes(part))) continue;
      phrase = true;
      break;
    }
    const pair = strict && other ? [excerpt(id, parts), excerpt(other[0], parts)] : undefined;
    return { id, strict, phrase, pair, exact: matches >= 4 && matches === parts.length };
  };
}
function counter() {
  let picked = 0,
    correct = 0;
  const chosen = new Map<string, Map<number, boolean>>();
  return {
    add(id: string, turn: number, truth?: number) {
      picked++;
      if (turn === truth) correct++;
      const seen = chosen.get(id) ?? new Map<number, boolean>();
      seen.set(turn, (seen.get(turn) ?? false) || truth === turn);
      chosen.set(id, seen);
    },
    get() {
      const dual = [...chosen.values()].filter((m) => m.size >= 2);
      return {
        picked,
        correct,
        meetings: chosen.size,
        dual: dual.length,
        dualCorrect: dual.filter((m) => [...m.values()].filter(Boolean).length >= 2).length,
      };
    },
  };
}
const bucket = () => ({ total: 0, top: counter(), strict: counter(), exact: counter(), phrase: counter() });
type Comparison = { texts: string[]; stage: boolean; meeting: string; turn: number; truth?: number };
export function auditTurnRecovery(
  ws: string,
  docs: (BusinessMeeting & { workspace: string })[],
  anchors: Awaited<ReturnType<typeof readActionAnchors>>,
  comparisons?: Comparison[],
) {
  const stage = bucket(),
    legacy = bucket();
  const index = new Map<string, number[]>();
  for (const a of anchors)
    if (a.workspace === ws && Array.isArray(a.turns)) {
      const k = a.meeting + ':' + a.key;
      index.set(k, [...(index.get(k) ?? []), ...a.turns]);
    }
  let missing = 0;
  for (const d of docs) {
    if (!ws || ws !== d.workspace) continue;
    const raw = d.nodes.some((n) => n.originalAction && n.sourceText);
    if (!raw) missing++;
    const search = turnIndex(d.text);
    const verify = sourceLocator(d.text);
    const seen = new Set<string>();
    for (const n of d.nodes) {
      if (
        !n.key ||
        !n.sourceText ||
        !['mn.commitment', 'mn.decision'].includes(n.kind) ||
        !!n.originalAction !== raw
      )
        continue;
      const text = norm(n.sourceText);
      if (!text || seen.has(text)) continue;
      const predicted = search(text);
      const truth = n.quote ? verify(n.quote, index.get(d.id + ':' + n.key) ?? [])?.turn : undefined;
      if (raw && !truth) continue;
      seen.add(text);
      const group = raw ? stage : legacy;
      group.total++;
      if (!predicted) continue;
      if (predicted.pair)
        comparisons?.push({
          texts: [text, ...predicted.pair],
          stage: raw,
          meeting: d.id,
          turn: predicted.id,
          truth,
        });
      group.top.add(d.id, predicted.id, truth);
      if (predicted.strict) group.strict.add(d.id, predicted.id, truth);
      if (predicted.phrase) group.phrase.add(d.id, predicted.id, truth);
      if (predicted.exact) group.exact.add(d.id, predicted.id, truth);
    }
  }
  const summary = (b: ReturnType<typeof bucket>) => {
    const read = (m: ReturnType<typeof counter>) =>
      b === stage ? m.get() : { ...m.get(), correct: null, dualCorrect: null };
    return {
      total: b.total,
      top: read(b.top),
      strict: read(b.strict),
      exact: read(b.exact),
      phrase: read(b.phrase),
    };
  };
  return { missing, stage: summary(stage), legacy: summary(legacy) };
}
export async function reviewTurnRecovery(
  ws: string,
  docs: Parameters<typeof auditTurnRecovery>[1],
  anchors: Parameters<typeof auditTurnRecovery>[2],
  encode: (texts: string[]) => Promise<number[][][]>,
) {
  const comparisons: Comparison[] = [];
  const raw = auditTurnRecovery(ws, docs, anchors, comparisons);
  const texts = [...new Set(comparisons.flatMap((c) => c.texts))];
  const vectors = texts.length ? await encode(texts) : [];
  if (vectors.length !== texts.length) throw Error('turn vector count');
  const lookup = new Map(texts.map((t, i) => [t, vectors[i][0] ?? []]));
  const stage = counter(),
    legacy = counter();
  for (const c of comparisons) {
    const [a, b, d] = c.texts.map((t) => lookup.get(t)!);
    if (!a.length || b.length !== a.length || d.length !== a.length) continue;
    const dot = (x: number[]) => a.reduce((s, t, i) => s + t * x[i], 0);
    if (dot(b) > dot(d) && dot(b) > 0) (c.stage ? stage : legacy).add(c.meeting, c.turn, c.truth);
  }
  return {
    ...raw,
    stage: { ...raw.stage, semantic: stage.get() },
    legacy: { ...raw.legacy, semantic: { ...legacy.get(), correct: null, dualCorrect: null } },
  };
}
