import type { BusinessEdge } from '../../meeting-notes/index.js';
import type { Angle } from './angles.js';

const day = 86400000;
const utcDay = (s?: string) => Date.parse(s?.slice(0, 10) ?? '');
const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
type Source = { meetingId: string; turn: number };

// Reading priority, not a probability of correctness. No inference from the rest of a matched line.
export function scoreAngle(angle: Angle, edges: BusinessEdge[], asOf: number) {
  if (angle.kind !== 'business') return;
  const dates = new Map<number, number>();
  const actions = new Map<number, number>();
  const lines = new Set<string>(),
    quotes = new Set<string>();
  const owners = new Map<string, string>();
  for (const m of angle.matches) {
    if (!m.session || !m.citation || !m.from) continue;
    owners.set(m.from, m.citation.meetingId);
    lines.add(m.key);
    quotes.add(m.session + ':' + m.citation.turn);
    const at = utcDay(m.at);
    if (!Number.isFinite(at)) continue;
    // Collapse duplicate meetings to one action-bearing session, at its earliest observation.
    dates.set(m.session, Math.min(dates.get(m.session) ?? at, at));
    if (m.factKind === 'decision' || m.factKind === 'commitment')
      actions.set(m.session, Math.min(actions.get(m.session) ?? at, at));
  }
  const end = asOf > 0 ? Math.floor(asOf / day) * day : NaN;
  let previous = 0,
    current = 0;
  for (const at of actions.values()) {
    const age = (end - at) / day;
    if (age >= 0 && age < 14) current++;
    else if (age >= 14 && age < 28) previous++;
  }
  const acceleration =
    previous > 0 ? Math.round((100 * (current - previous)) / (current + previous + 2)) : null;
  const evidence = 12 * Math.min(5, quotes.size) + 10 * Math.min(4, lines.size);
  const weeks = new Set([...dates.values()].map((at) => Math.floor((end - at) / (7 * day)))).size;
  const persistence = 15 * Math.min(4, dates.size) + 10 * Math.min(4, weeks);
  let contrast: number | null = null,
    reason: string | undefined,
    basis: Source | undefined,
    prior: Source | undefined;
  for (const e of edges) {
    if (
      e.status !== 'active' ||
      !e.from ||
      owners.get(e.from) !== e.meetingId ||
      !Number.isSafeInteger(e.turn) ||
      !e.turn ||
      e.turn < 1
    )
      continue;
    const value = e.rel === 'supersedes' && e.cross ? 65 : e.rel === 'contested_by' && !e.cross ? 20 : 0;
    if (value > (contrast ?? 0)) {
      contrast = value;
      reason = value === 65 ? '后会替代旧决定，仍需确认是否改变方向' : '同场出现分歧，尚无逆转证据';
      basis = { meetingId: e.meetingId, turn: e.turn };
    }
  }
  if (angle.contrastPair) {
    contrast = 80;
    reason = '模型提示前后反差，需核对两处原话';
    prior = angle.contrastPair.prior;
    basis = angle.contrastPair.later;
  }
  const total = clamp(
    0.4 * evidence + 0.3 * persistence + 0.15 * (acceleration ?? 0) + 0.15 * (contrast ?? 0),
  );
  return {
    total,
    contrast,
    reason,
    basis,
    prior,
    expectation: angle.contrastPair?.expectation,
    result: angle.contrastPair?.result,
    acceleration,
    previous,
    current,
    through: Number.isFinite(end) ? new Date(end).toISOString().slice(0, 10) : undefined,
    evidence,
    persistence,
    quotes: quotes.size,
    lines: lines.size,
    sessions: dates.size,
    weeks,
  };
}
