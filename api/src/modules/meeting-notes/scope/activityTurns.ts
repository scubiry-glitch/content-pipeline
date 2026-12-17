import { sourceLocator } from './actionSources.js';
import { buildStage0, type Stage0Turn } from '../runs/staged/stage0.js';

function uniqueTurns(turns: Stage0Turn[]) {
  const counts = new Map<string, number>();
  for (const t of turns) counts.set(t.text, (counts.get(t.text) ?? 0) + 1);
  return counts;
}

// Hidden paragraphs can shift all later ordinals. Always return the original
// numbered turn. A relocated quote alone cannot establish visibility.
export function visibleActivityTurns(content: string, turns: Stage0Turn[]) {
  if (!content.includes('<!--')) return turns;
  const body = content.replace(/<!--[\s\S]*?(?:-->|$)/gu, ' ');
  const visible = buildStage0({ content: body }).turns;
  const before = uniqueTurns(turns),
    after = uniqueTurns(visible);
  return turns.filter((t) => {
    const text = t.text;
    if (!text || text.includes('<!--') || text.includes('-->')) return false;
    if (before.get(text) !== 1 || after.get(text) !== 1) return false;
    const start = content.indexOf(text);
    return start >= 0 && start === content.lastIndexOf(text) && body.includes(text);
  });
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
