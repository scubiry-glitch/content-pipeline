import { buildStage0 } from '../runs/staged/stage0.js';
import { sourceLabelIndex } from '../parse/speakerLabels.js';
import type { LanePerson, ReviewedName } from '../review/participantLane.js';

type Quote = { who: string; quote: string; turn?: number; reported?: boolean; stance?: string };
type Side = { ref: string; label: string; identity: string };
export type TensionDisplay = { display_between: string[]; display_moments?: Quote[] };
const clean = (s: string) => s.normalize('NFKC').replace(/\s+/gu, '');
function asQuote(value: any): Quote | undefined {
  if (typeof value === 'string') {
    const m = /^(local:\d+|[^：:]+?)(?:\s*[（(]#t(\d+)[)）])?\s*[：:]\s*(转述[：:]\s*)?(.+)$/u.exec(value);
    if (m) return { who: m[1].trim(), quote: m[4], turn: m[2] ? Number(m[2]) : undefined, reported: !!m[3] };
  } else if (value && typeof value === 'object') {
    const who = value.who || value.by, quote = value.quote || value.text;
    if (typeof who === 'string' && typeof quote === 'string') return { who, quote, turn: value.turn,
      reported: value.reported === true, ...(typeof value.stance === 'string' ? { stance: value.stance } : {}) };
  }
}

/** A label on a transcript is usable within this meeting even without a cross-meeting person ID. */
export function sourceTensionReader(content: string, roster: LanePerson[], reviews: Record<string, ReviewedName>) {
  const stage = buildStage0({ content });
  const speakers = new Map(stage.speakers.map(s => [s.key, s.label]));
  const sourceLabel = sourceLabelIndex([...speakers.values()]);
  const turns = stage.turns.map(t => ({
    n: t.n, speaker: speakers.get(t.speaker ?? ''), timestamped: t.start != null,
    text: clean(t.text.replace(/^[^\n]+[(（]\d{1,2}:\d{2}:\d{2}[)）][:：]\s*\n/u, '')),
  }));
  const namedSpeakers = new Set(turns.filter(t => t.timestamped).map(t => t.speaker));
  const rosterById = new Map(roster.map(p => [p.id, p]));
  return (row: any, card: any, resolve: (ref: string) => string | undefined) => {
    const global = row.between_ids?.[0] as string | undefined, globalName = row.between_names?.[0];
    const getLabel = (ref: string) => {
      const lane = resolve(ref);
      const person = lane ? rosterById.get(lane) : undefined;
      const raw = person?.name || (global && ref === global ? globalName : ref);
      const named = raw && (sourceLabel(raw) || sourceLabel(reviews[raw]?.canonicalName ?? ''));
      const alias = person?.rawLabel;
      const binding = alias ? reviews[alias] : undefined;
      const recorded = alias && binding?.reviewed && !binding.rejected && binding.confirmedId === person?.id
        ? sourceLabel(alias) : undefined;
      if (named && recorded && named !== recorded) return;
      const label = recorded || named;
      if (!label || (!lane && !namedSpeakers.has(label))) return;
      return label;
    };
    const globalLabel = global && getLabel(global);
    if (global && !globalLabel) return;
    const sides: Side[] = [];
    for (const ref of card.between) {
      if (typeof ref !== 'string') return;
      const label = getLabel(ref);
      if (!label) continue;
      const lane = resolve(ref), raw = (lane && rosterById.get(lane)?.name) || ref;
      const confirmed = reviews[label]?.confirmedId || reviews[raw]?.confirmedId;
      const refId = label === globalLabel ? global! : (lane || label);
      if (label === globalLabel && confirmed && confirmed !== global) return;
      sides.push({ label, ref: refId, identity: confirmed || label });
    }
    if (new Set(sides.map(s => s.label)).size !== sides.length || new Set(sides.map(s => s.identity)).size !== sides.length ||
        (global && !sides.some(s => s.ref === global))) return;
    const moments: Quote[] = [];
    const candidates = [...(Array.isArray(card.positions) ? card.positions : []),
      ...(Array.isArray(row.moments) ? row.moments : []), ...(Array.isArray(card.moments) ? card.moments : [])];
    for (const value of candidates) {
      const q = asQuote(value);
      if (!q) continue;
      const side = sides.find(s => s.label === getLabel(q.who));
      const needle = clean(q.quote);
      if (!side || needle.length < 6) continue;
      const matches = q.turn != null ? turns.filter(t => t.n === q.turn && t.text.includes(needle))
        : turns.filter(t => t.text.includes(needle));
      if (matches.length !== 1 || matches[0].speaker !== side.label) continue;
      if (!moments.some(m => m.who === side.ref && clean(m.quote) === needle)) {
        moments.push({ ...q, who: side.ref, turn: matches[0].n });
      }
    }
    const distinct = moments.filter(m => !moments.some(other => other.who !== m.who && clean(other.quote) === clean(m.quote)));
    const supported = sides.filter(s => distinct.some(m => m.who === s.ref));
    if (!supported.length || (global && !supported.some(s => s.ref === global))) return;
    return { display_between: supported.map(s => s.ref), display_moments: distinct };
  };
}
