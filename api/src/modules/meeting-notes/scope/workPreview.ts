import { z } from 'zod';

export type PreviewMode = 'prefix' | 'spread';

// Inputs are the already authorized, time-filtered facts from one meeting.
// Short facts return their unused budget to the remaining items.
export function previewText(facts: { claim: string; quote: string }[], mode: PreviewMode) {
  const parts = facts.map((f) => f.claim || f.quote).filter(Boolean);
  if (mode === 'prefix') return Array.from(parts.join('。')).slice(0, 180).join('');
  if (!parts.length) return '';
  const letters = parts.map((t) => Array.from(t));
  let left = 180 - (parts.length - 1);
  const sizes = Array<number>(parts.length).fill(0);
  let remaining = parts.length;
  for (const i of letters.map((_, i) => i).sort((a, b) => letters[a].length - letters[b].length)) {
    const n = Math.min(letters[i].length, Math.floor(left / remaining));
    sizes[i] = n;
    left -= n;
    remaining--;
  }
  return letters.map((chars, i) => chars.slice(0, sizes[i]).join('')).join('。');
}

const selection = z.array(z.string()).max(5);
export function openSelection(eligible: string[], raw: string) {
  const handles = new Map(eligible.slice(0, 20).map((id, i) => ['R' + (i + 1), id]));
  let selected: string[];
  try {
    selected = selection.parse(JSON.parse(raw));
  } catch {
    return;
  }
  if (new Set(selected).size !== selected.length || selected.some((code) => !handles.has(code))) return;
  return selected.map((code) => handles.get(code)!);
}
