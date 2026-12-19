import { createHash } from 'node:crypto';
import { z } from 'zod';
import { workTerms } from '../../scope/workProfiles.js';
import { veto } from '../../scope/projectProof.js';
import { speechParts, visibleActivityTurns } from '../../scope/activityTurns.js';
import { buildStage0 } from './stage0.js';
import type { S3Fact } from './stage3.js';

type Identity = { workspace: string; meeting: string; runId: string; promptVersion: string };
type Fact = Pick<S3Fact, 'anchorTurns' | 'quote' | 'object'>;
const index = z.number().int().nonnegative().safe();
const row = z.tuple([index, index, index, index, z.array(z.tuple([index, index])).max(128)]);
const schema = z
  .object({
    rows: z.array(row).min(1).max(128),
    hash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
type Span = z.infer<typeof row>;

function digest(ctx: Identity, content: string, count: number, rows: Span[]) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'fact-spans:v1',
        ctx.workspace,
        ctx.meeting,
        ctx.runId,
        ctx.promptVersion,
        count,
        rows,
      ]),
    )
    .update(content)
    .digest('hex');
}
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const compact = (s: string) => norm(s).replace(/\s+/gu, '');
function voices(content: string) {
  const visible = visibleActivityTurns(content, buildStage0({ content }).turns);
  return new Map(visible.map((t) => [t.n, speechParts(t).map(compact)]));
}
function valid(ctx: Identity) {
  return !!(ctx.workspace && ctx.meeting && ctx.runId && ctx.promptVersion);
}

// Match the replay's literal work vocabulary. A summarized object may be
// unquoted as a whole. Never retain words absent from its own quotation.
export function groundedTerms(item: string, quote: string) {
  if (veto.test(item) || veto.test(quote)) return [];
  return workTerms(item, '\0', norm(quote));
}

// Offsets use UTF-16 in normalized, whitespace-free speech. A located
// citation with no terms still excludes its turn as independent evidence.
export function captureFactSpans(ctx: Identity, content: string, facts: Fact[]) {
  if (!valid(ctx) || !facts.length || !content) return;
  const turns = voices(content);
  const rows: Span[] = [];
  let total = 0;
  nextFact: for (const f of facts) {
    if (!f.quote) continue;
    const q = compact(f.quote);
    if (q.length < 6) continue;
    let hit: [number, number, number] | undefined;
    for (const n of new Set(f.anchorTurns)) {
      for (const [i, text] of (turns.get(n) ?? []).entries()) {
        const start = text.indexOf(q);
        if (start < 0) continue;
        if (hit || start !== text.lastIndexOf(q)) continue nextFact;
        hit = [n, i, start];
      }
    }
    if (!hit) continue;
    const item = typeof f.object === 'string' ? f.object : f.object.name;
    const terms = groundedTerms(item, f.quote);
    const positions = terms.map((t): [number, number] => [q.indexOf(t), t.length]);
    total += positions.length;
    if (rows.length >= 128 || positions.length > 128 || total > 1024 || positions.some(([j]) => j < 0))
      return;
    rows.push([...hit, q.length, positions]);
  }
  if (total) return { rows, hash: digest(ctx, content, facts.length, rows) };
}

// Used only after replacement in an original-run audit. The digest detects
// changes. It cannot establish that a claim is still active.
export function restoreFactSpans(ctx: Identity, content: string, count: number, raw: unknown) {
  if (!valid(ctx) || !content || !Number.isSafeInteger(count) || count < 1) return [];
  const saved = schema.safeParse(raw);
  if (
    !saved.success ||
    saved.data.rows.length > count ||
    digest(ctx, content, count, saved.data.rows) !== saved.data.hash
  )
    return [];
  const turns = voices(content);
  const out: { turn: number; terms: string[] }[] = [];
  let total = 0;
  for (const [turn, i, start, length, positions] of saved.data.rows) {
    const text = turns.get(turn)?.[i];
    if (!text || start + length > text.length || length < 6) return [];
    const quote = text.slice(start, start + length);
    if (text.indexOf(quote) !== start || text.lastIndexOf(quote) !== start) return [];
    const terms: string[] = [];
    for (const [j, size] of positions) {
      if (++total > 1024 || size < 2 || j + size > length) return [];
      terms.push(quote.slice(j, j + size));
    }
    out.push({ turn, terms });
  }
  return total ? out : [];
}
