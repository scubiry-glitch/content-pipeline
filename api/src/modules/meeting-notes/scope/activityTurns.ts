import { sourceLocator, speechParts } from './actionSources.js';
import { buildStage0, type Stage0Turn } from '../runs/staged/stage0.js';

function uniqueTurns(turns: Stage0Turn[]) {
  const counts = new Map<string, number>();
  for (const t of turns) counts.set(t.text, (counts.get(t.text) ?? 0) + 1);
  return counts;
}

// Hidden paragraphs can shift all later ordinals. Always return the original
// numbered turn. A relocated quote alone cannot establish visibility.
function unhidden(content: string, turns: Stage0Turn[]) {
  if (!content.includes('<!--')) return turns;
  const body = content.replace(/<!--[\s\S]*?(?:-->|$)/gu, ' ');
  const visible = buildStage0({ content: body }).turns;
  // A closed note at the end of a plain turn leaves the preceding words
  // intact. Never join text across a comment or shift recorded voice offsets.
  const candidates = turns.map((t) => {
    const start = t.text.indexOf('<!--');
    if (t.speechSpans || start <= 0 || t.text.indexOf('-->') !== t.text.length - 3) return t;
    const prefix = t.text.slice(0, start).trimEnd();
    return prefix && content.includes(t.text) ? { ...t, text: prefix } : t;
  });
  const before = uniqueTurns(candidates),
    after = uniqueTurns(visible);
  return candidates.filter((t) => {
    const text = t.text;
    if (!text || text.includes('<!--') || text.includes('-->')) return false;
    if (before.get(text) !== 1 || after.get(text) !== 1) return false;
    const start = content.indexOf(text);
    return start >= 0 && start === content.lastIndexOf(text) && body.includes(text);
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

export function activityLocator(content: string): ReturnType<typeof sourceLocator> {
  const locate = sourceLocator(content);
  if (!content.includes('<!--')) return locate;
  const visible = new Set(visibleActivityTurns(content, buildStage0({ content }).turns).map((t) => t.n));
  return (quote, points) => {
    const hit = locate(quote, points);
    return hit && visible.has(hit.turn) ? hit : undefined;
  };
}
