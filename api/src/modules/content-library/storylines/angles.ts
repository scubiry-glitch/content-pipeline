import { createHash } from 'node:crypto';
import type { BusinessEdge } from '../../meeting-notes/index.js';
import type { Track } from './perspectives.js';
import { withdrawn } from './changes.js';

const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const templates = {
  based_on: ['跨会引用', 'decision', true],
  implements: ['同场落实', 'commitment', false],
  blocks: ['同场阻塞', 'question', false],
} as const;
type Kind = keyof typeof templates;
type Citation = { meetingId: string; turn: number };
type Match = {
  session?: number;
  factKind?: string;
  agenda?: string;
  text?: string;
  key: string;
  label: string;
  from?: string;
  to?: string;
  at?: string;
  citation?: Citation;
};
export type Angle = {
  id: string;
  kind: Kind | 'subject' | 'topic' | 'business';
  meetings?: number;
  asOf?: number;
  contrastPair?: { prior: Citation; later: Citation; expectation: string; result: string };
  historical?: boolean;
  setAside?: boolean;
  question?: string;
  title: string;
  anchor?: Citation;
  matches: Match[];
  version: string;
  recommended: boolean;
  count: number;
};
type Group = { kind: 'subject' | 'topic'; id: string; label: string; keys: string[] };
const valid = (turn?: number): turn is number => Number.isSafeInteger(turn) && Number(turn) > 0;

// Only the query definition contributes to identity. No line list or historical permission is persisted.
export function buildAngles(
  ws: string,
  scope: string | null,
  tracks: Track[],
  edges: BusinessEdge[],
  families: ReadonlyMap<string, string>,
  groups: Group[] = [],
  requested?: Set<string>,
) {
  const result: Angle[] = [];
  const owners = new Map<string, Map<Track, Track['facts'][number]>>();
  const labels = new Map<string, string>();
  for (const t of tracks) {
    if (t.archived) continue;
    labels.set(t.key, t.label);
    for (const f of t.facts) {
      const rows = owners.get(f.id) ?? new Map();
      rows.set(t, f);
      owners.set(f.id, rows);
    }
  }
  const incoming = new Map<string, BusinessEdge[]>();
  for (const e of edges) {
    if (e.status !== 'active' || !e.from || !valid(e.turn) || !Object.hasOwn(templates, e.rel)) continue;
    const list = incoming.get(e.to) ?? [];
    list.push(e);
    incoming.set(e.to, list);
  }
  const identity = (kind: string, id: string) => hash(['angle-v1', ws, scope, kind, id]);
  function add(id: string, kind: Angle['kind'], title: string, matches: Match[], anchor?: Citation) {
    matches.sort(
      (a, b) =>
        (b.at ?? '').localeCompare(a.at ?? '') ||
        a.key.localeCompare(b.key) ||
        (a.from ?? '').localeCompare(b.from ?? '') ||
        (a.citation?.turn ?? 0) - (b.citation?.turn ?? 0),
    );
    const count = new Set(matches.map((m) => m.key)).size;
    const recommended = !!anchor && count >= 2;
    if (!recommended && anchor && requested && !requested.has(id)) return;
    const version = hash([anchor, matches.map((m) => [m.key, m.from, m.to, m.citation])]);
    result.push({ id, kind, title, anchor, matches, version, recommended, count });
  }
  for (const [target, rows] of owners) {
    if (rows.size !== 1) continue;
    const [[parent, to]] = [...rows];
    if (to.kind !== 'decision' || withdrawn(to) || !valid(to.turn) || to.state === 'superseded') continue;
    const anchor = { meetingId: to.meetingId, turn: to.turn };
    for (const kind of Object.keys(templates) as Kind[]) {
      const [label, source, cross] = templates[kind];
      const id = identity(kind, target);
      if (requested && !requested.has(id) && !incoming.has(target)) continue;
      const matches = new Map<string, Match>();
      for (const e of incoming.get(target) ?? []) {
        if (e.rel !== kind || e.cross !== cross || !e.from || !valid(e.turn)) continue;
        const src = owners.get(e.from);
        if (src?.size !== 1) continue;
        const [[child, from]] = [...src];
        if (
          parent === child ||
          from.kind !== source ||
          withdrawn(from) ||
          from.state === 'superseded' ||
          from.project !== to.project ||
          from.meetingId !== e.meetingId ||
          from.family !== families.get(e.meetingId) ||
          (from.family !== to.family) !== cross
        )
          continue;
        const m = {
          key: child.key,
          label: child.label,
          from: e.from,
          to: target,
          at: e.at,
          citation: { meetingId: e.meetingId, turn: e.turn },
        };
        matches.set(JSON.stringify([m.key, m.from, m.citation]), m);
      }
      add(id, kind, label + ' · ' + to.text, [...matches.values()], anchor);
    }
  }
  for (const g of groups) {
    const matches = [...new Set(g.keys)].flatMap((key) =>
      labels.has(key) ? [{ key, label: labels.get(key)! }] : [],
    );
    add(identity(g.kind, g.id), g.kind, (g.kind === 'subject' ? '主体' : '议题') + ' · ' + g.label, matches);
  }
  return result.sort(
    (a, b) =>
      Number(b.recommended) - Number(a.recommended) ||
      (b.matches[0]?.at ?? '').localeCompare(a.matches[0]?.at ?? '') ||
      b.count - a.count ||
      a.id.localeCompare(b.id),
  );
}
