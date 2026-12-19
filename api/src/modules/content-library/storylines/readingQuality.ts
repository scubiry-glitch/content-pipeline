import type { BusinessEdge } from '../../meeting-notes/index.js';
import { complete, withdrawn } from './changes.js';
import { normalized, workObjects, type Fact, type Track } from './perspectives.js';

type Point = Pick<Fact, 'meetingId' | 'turn' | 'at' | 'kind' | 'text'> & { excerpt?: string };
export type Reading = {
  key: string;
  basis: 'turn' | 'progress' | 'discussion';
  rel?: string;
  before: Point;
  after: Point;
};
type Candidate = Reading & { identity: string; local: boolean };
const turns = new Set([
  'supersedes',
  'falsifies',
  'confirms',
  'resolves',
  'invalidates',
  'validates',
  'completes',
  'cancels',
]);
const progress = new Set(['progresses', 'based_on']);
const tier = { turn: 0, progress: 1, discussion: 2 };
const anchored = (turn?: number) => Number.isSafeInteger(turn) && !!turn && turn > 0;
const point = ({ meetingId, turn, at, kind, text }: Fact): Point => ({
  meetingId,
  turn,
  at,
  kind,
  text: text.trim().slice(0, 180),
});
const compare = (a: Candidate, b: Candidate) =>
  tier[a.basis] - tier[b.basis] ||
  (b.after.at ?? '').localeCompare(a.after.at ?? '') ||
  Number(b.local) - Number(a.local) ||
  a.identity.localeCompare(b.identity) ||
  a.key.localeCompare(b.key) ||
  (a.rel ?? '').localeCompare(b.rel ?? '') ||
  (a.after.turn ?? 0) - (b.after.turn ?? 0);

// Compare different statements on one specific work object. A question alone
// or an additional transcription of the same meeting is not a development.
function discussion(t: Track, repeated: ReadonlySet<string>): Candidate[] {
  const groups = new Map<string, Fact[]>();
  for (const f of t.facts) {
    if (
      repeated.has(f.id) ||
      !anchored(f.turn) ||
      !f.at ||
      !['decision', 'commitment', 'question'].includes(f.kind) ||
      withdrawn(f) ||
      complete(f) ||
      f.state === 'superseded'
    )
      continue;
    const text = normalized(f.text);
    if (!text) continue;
    for (const obj of workObjects(t.label, f, text)) {
      const key = JSON.stringify([f.project, obj]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(f);
    }
  }
  const results: Candidate[] = [];
  for (const group of groups.values()) {
    // Repeating an old statement must not refresh its date or create a new pair.
    const distinct = new Map<string, Fact>();
    for (const f of group.sort((a, b) => a.at!.localeCompare(b.at!) || a.id.localeCompare(b.id))) {
      const text = normalized(f.text);
      if (!distinct.has(text)) distinct.set(text, f);
    }
    const facts = [...distinct.values()];
    const sustained = new Set(facts.map((f) => f.family)).size >= 3;
    for (const later of [...facts].reverse()) {
      const prior = facts.find(
        (f) =>
          f.family !== later.family &&
          f.at! < later.at! &&
          (sustained
            ? f.kind !== 'question' || later.kind !== 'question'
            : f.kind !== later.kind && f.kind !== 'question' && later.kind !== 'question'),
      );
      if (!prior) continue;
      results.push({
        key: t.key,
        basis: 'discussion',
        before: point(prior),
        after: point(later),
        local: true,
        identity: JSON.stringify([prior.id, later.id]),
      });
      break;
    }
  }
  return results;
}

// All inputs have passed visibleStorylineEvidence. Only anchored, active
// relations can say what happened. No joining by subject, project or date.
export function rankReadings(
  tracks: Track[],
  edges: BusinessEdge[],
  families: ReadonlyMap<string, string>,
  history: Fact[] = [],
): Reading[] {
  const prior = new Map(history.filter((f) => f.state === 'superseded').map((f) => [f.id, f]));
  const owners = new Map<string, Set<string>>();
  const facts = new Map<string, Fact>();
  const candidates: Candidate[] = [];
  for (const t of tracks) {
    if (t.archived) continue;

    for (const f of t.facts) {
      if (!f.text.trim() || withdrawn(f)) continue;
      facts.set(f.id, f);
      if (!owners.has(f.id)) owners.set(f.id, new Set());
      owners.get(f.id)!.add(t.key);
    }
  }
  const repeated = new Set<string>();
  for (const e of edges) {
    if (!e.cross || e.status !== 'active' || !anchored(e.turn)) continue;
    const before = facts.get(e.to) ?? (e.rel === 'supersedes' && e.from ? prior.get(e.to) : undefined),
      after = e.from ? facts.get(e.from) : undefined;
    const family = families.get(e.meetingId) ?? e.meetingId;
    if (!before || before.family === family || !before.at || !(Date.parse(before.at) < Date.parse(e.at)))
      continue;
    if (
      e.from &&
      (!after ||
        after.meetingId !== e.meetingId ||
        after.family !== family ||
        after.project !== before.project)
    )
      continue;
    if (after && (e.rel === 'reaffirms' || e.rel === 'same_as')) repeated.add(after.id);
    if (!turns.has(e.rel) && !progress.has(e.rel)) continue;
    if (after && normalized(before.text) === normalized(after.text)) continue;
    const previous = owners.get(e.to) ?? new Set<string>();
    const next = after ? owners.get(after.id)! : previous;
    for (const key of new Set([...previous, ...next])) {
      candidates.push({
        key,
        basis: turns.has(e.rel) ? 'turn' : 'progress',
        rel: e.rel,
        before: point(before),
        after: after
          ? { ...point(after), turn: e.turn, at: e.at }
          : { meetingId: e.meetingId, turn: e.turn, at: e.at, kind: 'report', text: '' },
        local: previous.has(key) && next.has(key),
        identity: JSON.stringify([e.to, e.from ?? family]),
      });
    }
  }
  // Prefer the latest verified development on each line, then compare lines
  // by the significance of that development. No stale turn can mask a follow-up.
  const latest = new Map<string, string>();
  for (const c of candidates) {
    if (c.after.at! > (latest.get(c.key) ?? '')) latest.set(c.key, c.after.at!);
  }
  for (const t of tracks) if (!t.archived) candidates.push(...discussion(t, repeated));
  const seen = new Set<string>(),
    selected = new Map<string, Reading>();
  for (const { identity, local, ...item } of candidates.sort(compare)) {
    if (
      (item.basis !== 'discussion' && latest.get(item.key) !== item.after.at) ||
      seen.has(identity) ||
      selected.has(item.key)
    )
      continue;
    seen.add(identity);
    selected.set(item.key, item);
  }
  return [...selected.values()];
}
