import { buildStage0, type Stage0Turn } from '../runs/staged/stage0.js';

// An empty span list is explicit evidence that this paragraph contains
// no recorded speech. Ordinary transcripts have no span metadata.
export function speechParts(t: Stage0Turn) {
  return t.speechSpans?.map(({ from, to }) => t.text.slice(from, to)) ?? [t.text];
}

function uniqueTurns(turns: Stage0Turn[]) {
  const counts = new Map<string, number>();
  for (const t of turns) counts.set(t.text, (counts.get(t.text) ?? 0) + 1);
  return counts;
}

function sameSpeech(a: Stage0Turn, b: Stage0Turn) {
  const left = a.speechSpans;
  const right = b.speechSpans;
  if (!left || !right) return !left && !right && !!a.speaker === !!b.speaker;
  return left.length === right.length &&
    left.every((s, i) => s.from === right[i].from && s.to === right[i].to);
}

// Hidden paragraphs can shift all later ordinals. Always return the original
// numbered turn. A relocated quote alone cannot establish visibility.
function unhidden(content: string, turns: Stage0Turn[]) {
  if (!content.includes('<!--')) return turns;
  // A comment may span several numbered paragraphs. Treat it as a hard
  // boundary when parsing the visible transcript, never as a join.
  const comment = /<!--[\s\S]*?(?:-->|$)/gu;
  const visible = buildStage0({ content: content.replace(comment, '\n\n') }).turns;
  const compact = (s: string) => s.replace(/\s+/gu, '');
  const raw = compact(content);
  const sections = content.split(comment).map(compact);
  // The long-document fallback merges short paragraphs. Removing a note
  // can change those boundaries. Only unlabelled speech can use this check.
  const plain = visible.map((t) => (t.speechSpans || t.speaker) ? '\0' : compact(t.text)).join('');
  const verified = new Map(visible.map((t) => [t.text, t]));
  const candidates = turns.map((t) => {
    if (t.speechSpans) return t;
    // Keep only a single uninterrupted fragment at a note boundary.
    // Verify it independently below, including when a delimiter is in
    // a different turn. A note surrounded by speech is ambiguous.
    const start = t.text.indexOf('<!--');
    const end = t.text.indexOf('-->');
    const left = end >= 0 && start <= 0 ? end + 3 : 0;
    const right = start > 0 && (end < 0 || end === t.text.length - 3) ? start : t.text.length;
    if (!left && right === t.text.length) return t;
    return { ...t, text: t.text.slice(left, right).trim() };
  });
  const before = uniqueTurns(candidates),
    after = uniqueTurns(visible);
  return candidates.filter((t) => {
    const text = t.text;
    if (!text || text.includes('<!--') || text.includes('-->')) return false;
    if (before.get(text) !== 1) return false;
    const key = compact(text);
    if (t.speechSpans || t.speaker) {
      const current = verified.get(text);
      if (!current || after.get(text) !== 1 || !sameSpeech(t, current)) return false;
    } else if (key.includes('\0') || !plain.includes(key)) return false;
    const start = raw.indexOf(key);
    return !!key && start >= 0 && start === raw.lastIndexOf(key) && sections.some((s) => s.includes(key));
  });
}

// Keep one record per original turn. Multiple voices in one paragraph
// cannot count as two turns. Rebase offsets without changing Stage's input.
export function visibleActivityTurns(content: string, turns: Stage0Turn[]): Stage0Turn[] {
  return unhidden(content, turns).flatMap((t) => {
    if (!t.speechSpans) return [t];
    if (!t.speechSpans.length) return [];
    const parts = speechParts(t);
    let offset = 0;
    const speechSpans = t.speechSpans.map(({ speaker }, i) => {
      const from = offset,
        to = from + parts[i].length;
      offset = to + 1;
      return { speaker, from, to };
    });
    return [{ ...t, text: parts.join('\n'), speechSpans }];
  });
}

// Use only after visibleActivityTurns. A paragraph can contain several
// local voice keys but still supplies just one numbered evidence anchor.
export function labelledSpeech(turn: Stage0Turn) {
  return speechParts(turn).flatMap((text, i) => {
    const speaker = turn.speechSpans ? turn.speechSpans[i].speaker : turn.speaker;
    return speaker && text.trim() ? [{ n: turn.n, speaker, text }] : [];
  });
}

// Positive statements use the voice section when marked. Rejections
// anywhere in the document still veto the proposed relationship.
export function activityText(content: string) {
  const turns = buildStage0({ content }).turns;
  if (turns.some((t) => t.speechSpans))
    return visibleActivityTurns(content, turns)
      .map((t) => t.text)
      .join('\n');
  return content.replace(/<!--[\s\S]*?(?:-->|$)/gu, ' ');
}

// Index by the original ordinal, including gaps left by hidden paragraphs.
export function activityLocator(content: string) {
  const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
  const compact = (s: string) => norm(s).replace(/\s+/gu, '');
  const visible = visibleActivityTurns(content, buildStage0({ content }).turns);
  const turns = new Map(visible.map((t) => [t.n, speechParts(t).map(norm)]));
  const locate = (quote: string, points: number[]) => {
    const needle = compact(quote);
    if (needle.length < 6 || !Array.isArray(points)) return;
    const hits = [...new Set(points)].flatMap((i) =>
      Number.isInteger(i) && i > 0
        ? (turns.get(i) ?? []).filter((part) => compact(part).includes(needle)).map((part) => ({ turn: i, part }))
        : [],
    );
    if (hits.length !== 1) return;
    const [{ turn, part }] = hits;
    const text = part.replace(/\s+/g, ' ');
    const positions = Array.from(text.matchAll(/\S/g), (m) => m.index!);
    const off = compact(text).indexOf(needle);
    if (compact(text).lastIndexOf(needle) !== off) return;
    const start = positions[off],
      end = positions[off + needle.length - 1] + 1;
    // The tokenizer accepts Unicode scalar values. Trim an incomplete
    // surrogate at a cut edge while leaving every complete pair intact.
    const context = text
      .slice(Math.max(0, start - 70), end + 70)
      .replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, '');
    return { turn, context };
  };
  return locate;
}
