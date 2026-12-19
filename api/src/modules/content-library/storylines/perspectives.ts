import type { BusinessEdge } from '../../meeting-notes/index.js';
import { complete, withdrawn } from './changes.js';

export type Fact = {
  id: string;
  meetingId: string;
  turn?: number;
  family: string;
  project?: string;
  projectName?: string;
  agenda?: string;
  at?: string;
  kind: string;
  state?: string | null;
  text: string;
};
export type Track = {
  key: string;
  label: string;
  lastAt: string | null;
  facts: Fact[];
  indexed?: boolean;
  archived?: boolean;
};
type Reference = {
  key: string;
  label: string;
  direction: 'prior' | 'next' | 'related';
  rel: string;
  turn: number;
  meetingId: string;
};
export type Perspective = {
  indexed: boolean;
  quality: 'change' | 'recurring' | 'lead';
  phase: 'active' | 'stalled' | 'completed' | 'history';
  meetings: number;
  workMeetings: number;
  examples: { meetingId: string; turn: number }[];
  lastChange: string | null;
  event?: { meetingId: string; rel: string; turn: number; at: string };
  related: Reference[];
};
const changes = new Set([
  'based_on',
  'reaffirms',
  'supersedes',
  'resolves',
  're_raises',
  'progresses',
  'completes',
  'cancels',
  'confirms',
  'falsifies',
  'validates',
  'invalidates',
  'reuses',
]);
const local = new Set([
  'implements',
  'blocks',
  'resolves',
  'underpins',
  'contested_by',
  'rejected_at',
  'abstracted_from',
]);
export const normalized = (s: string) =>
  s
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[\s。！？，、,.!?]+/gu, '');
const date = (s: string | null) => Date.parse(s ?? '') || 0;

export function workObjects(label: string, f: Fact, text: string) {
  const prefix = f.projectName ? f.projectName + ' · ' : '';
  const topic = normalized(label.startsWith(prefix) ? label.slice(prefix.length) : label);
  const objects: string[] = [];
  if (topic.length >= 4 && text.includes(topic) && topic !== normalized(f.projectName ?? ''))
    objects.push('topic:' + topic);
  const agenda = normalized(f.agenda ?? '');
  if (agenda.length >= 6 && agenda !== normalized(f.projectName ?? '')) objects.push('agenda:' + agenda);
  return objects;
}

function describe(t: Track, now: Date, event?: Perspective['event']): Perspective {
  const work = t.facts.filter((f) => f.kind === 'commitment' || f.kind === 'question');
  const live = work.filter((f) => !withdrawn(f));
  const current = t.facts.some((f) => f.kind === 'decision' && f.state === 'current');
  const lastChange = event && date(event.at) > date(t.lastAt) ? event.at : t.lastAt;
  const phase =
    t.archived || (!current && work.length && !live.length)
      ? 'history'
      : !current && live.length && live.every(complete)
        ? 'completed'
        : now.getTime() - date(lastChange) > 30 * 86400000
          ? 'stalled'
          : 'active';
  // Repeated independent work is worth surfacing, but cannot establish causality.
  // A legacy cross-project index must have support within at least one project.
  const repeated = new Map<string, { family: string; text: string; meetingId: string; turn: number }[]>();
  let workMeetings = 0;
  let examples: Perspective['examples'] = [];
  for (const f of t.facts) {
    if (!['decision', 'commitment'].includes(f.kind) || withdrawn(f)) continue;
    const text = normalized(f.text);
    if (!text || !f.turn || f.turn < 1 || !Number.isSafeInteger(f.turn)) continue;
    const objects = workObjects(t.label, f, text);
    for (const object of objects) {
      const key = JSON.stringify([f.project, object]);
      if (!repeated.has(key)) repeated.set(key, []);
      repeated.get(key)!.push({ family: f.family, text, meetingId: f.meetingId, turn: f.turn });
    }
  }
  for (const [, rows] of [...repeated].sort(([a], [b]) => a.localeCompare(b))) {
    const count = new Set(rows.map((r) => r.family)).size;
    if (count < 2 || count <= workMeetings) continue;
    rows.sort((a, b) => a.meetingId.localeCompare(b.meetingId) || a.turn - b.turn);
    const first = rows[0];
    let a = first,
      b = rows.find((x) => x.family !== first.family && x.text !== first.text);
    if (!b) {
      // When the first text is repeated verbatim elsewhere, use a distinct
      // statement from the first family to demonstrate actual differences.
      a = rows.find((x) => x.family === first.family && x.text !== first.text) ?? first;
      b = rows.find((x) => x.family !== a.family && x.text !== a.text);
    }
    if (!b) continue;
    workMeetings = count;
    examples = [a, b].map(({ meetingId, turn }) => ({ meetingId, turn }));
  }
  return {
    indexed: !!t.indexed,
    phase,
    lastChange,
    meetings: new Set(t.facts.map((f) => f.family)).size,
    workMeetings,
    examples,
    quality: event ? 'change' : workMeetings >= 2 ? 'recurring' : 'lead',
    event,
    related: [],
  };
}

// Both views use the same keys. A direct relation remains an edge, never a
// transitive membership change. Multi-owner endpoints cannot pick a sole parent.
export function perspectives(
  tracks: Track[],
  edges: BusinessEdge[],
  now: Date,
  families: ReadonlyMap<string, string> = new Map(),
) {
  const owners = new Map<string, Map<Track, Fact>>();
  for (const t of tracks)
    if (!t.archived)
      for (const f of t.facts) {
        if (!owners.has(f.id)) owners.set(f.id, new Map());
        owners.get(f.id)!.set(t, f);
      }
  const events = new Map<Track, Perspective['event']>();
  const refs = new Map<Track, Map<string, Reference>>();
  const ordered = [...edges].sort(
    (a, b) =>
      b.at.localeCompare(a.at) ||
      a.rel.localeCompare(b.rel) ||
      a.to.localeCompare(b.to) ||
      (a.from ?? '').localeCompare(b.from ?? '') ||
      a.meetingId.localeCompare(b.meetingId) ||
      (a.turn ?? 0) - (b.turn ?? 0),
  );
  for (const e of ordered) {
    const turn = e.turn;
    if (
      e.status !== 'active' ||
      !turn ||
      !Number.isSafeInteger(turn) ||
      turn < 1 ||
      !(e.cross ? changes : local).has(e.rel)
    )
      continue;
    const src = e.from ? owners.get(e.from) : undefined;
    const dest = owners.get(e.to);
    if (!dest || (e.from && !src) || (!e.cross && !src)) continue;
    const family = families.get(e.meetingId) ?? e.meetingId;
    const event = { meetingId: e.meetingId, at: e.at, rel: e.rel, turn };
    const add = (a: Track, b: Track, direction: Reference['direction']) => {
      if (a === b || src?.size !== 1 || dest.size !== 1) return;
      if (!refs.has(a)) refs.set(a, new Map());
      const key = JSON.stringify([b.key, direction, e.rel]);
      if (!refs.get(a)!.has(key))
        refs
          .get(a)!
          .set(key, { key: b.key, label: b.label, direction, rel: e.rel, turn, meetingId: e.meetingId });
    };
    for (const [parent, to] of dest) {
      if (e.cross ? to.family === family : to.family !== family) continue;
      if (!src) {
        if (!events.has(parent)) events.set(parent, event);
        continue;
      }
      for (const [child, from] of src) {
        if (from.project !== to.project || from.family !== family) continue;
        if (e.cross) {
          if (!events.has(parent)) events.set(parent, event);
          if (!events.has(child)) events.set(child, event);
        }
        add(child, parent, e.cross ? 'prior' : 'related');
        add(parent, child, e.cross ? 'next' : 'related');
      }
    }
  }
  const result = new Map<string, Perspective>();
  for (const t of tracks) {
    const view = describe(t, now, events.get(t));
    view.related = [...(refs.get(t)?.values() ?? [])];
    result.set(t.key, view);
  }
  return result;
}
