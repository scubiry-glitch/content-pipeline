import { createHash } from 'node:crypto';

export type TensionReviewKind = 'direct' | 'channels' | 'documented' | 'reported' | 'single' | 'options' | 'unclear' | 'no_source';
export interface TensionSourceReview {
  kind: TensionReviewKind;
  note: string;
  parties: string[];
  evidence: Array<{ line: number; quote: string; party?: string; speaker?: string; reported?: boolean }>;
}

/** Resolve a reviewed quotation without assigning it to a participant. */
export function tensionReviewAnchors(review: TensionSourceReview, lines: string[], turns: ReadonlyArray<{ n: number; text: string }>): number[] {
  const anchors = new Set<number>();
  for (const evidence of review.evidence) {
    if (!evidence || !Number.isInteger(evidence.line) || typeof evidence.quote !== 'string') continue;
    const line = evidence.line - 1;
    const quote = evidence.quote.trim();
    if (quote.length < 6 || !lines[line]?.includes(quote)) continue;
    if (lines.some((text, i) => i !== line && text.includes(quote))) continue;
    const matches = turns.filter(turn => turn.text.includes(quote));
    if (matches.length === 1) anchors.add(matches[0].n);
  }
  return [...anchors].sort((a, b) => a - b);
}

// A correction belongs to the transcript and the particular version of the card.
// Participant IDs and the author's original analysis stay available to their existing consumers.
export const currentTensionReviewsSql = `CASE WHEN metadata ? 'tensionSourceReview' THEN
  CASE WHEN metadata#>>'{tensionSourceReview,sourceHash}' = encode(sha256(convert_to(coalesce(content,''),'UTF8')),'hex')
    THEN metadata#>'{tensionSourceReview,cards}' END END`;

function ordered(value: any): any {
  if (Array.isArray(value)) return value.map(ordered);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]));
}

export function tensionCardFingerprint(card: Record<string, any>, run: string | null) {
  const fields = [run ?? null, card.topic ?? '', card.summary ?? '', card.between_ids ?? card.between ?? [],
    card.moments ?? [], card.positions ?? [], card.conflict ?? null];
  return createHash('sha256').update(JSON.stringify(ordered(fields))).digest('hex');
}

export function reviewedTensionFields(card: Record<string, any>, run: string | null, stored: any) {
  const review: TensionSourceReview | undefined = stored?.review;
  if (!review || !review.note || !Array.isArray(review.parties) || !Array.isArray(review.evidence) ||
      stored.fingerprint !== tensionCardFingerprint(card, run)) return;
  if (review.kind === 'no_source') return { source_review: review };
  return {
    source_review: review, summary: review.note, display_between: review.parties,
    display_moments: review.evidence.map(e => ({ who: e.party || e.speaker || '会议纪要',
      quote: e.quote, sourceLine: e.line, reported: e.reported === true })),
  };
}
