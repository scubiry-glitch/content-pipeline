// G5 local experiment. Inputs are already authorised facts, never meeting labels as work IDs.
import {
  advanceDiscovery,
  type GrowthState,
} from '../../src/modules/content-library/storylines/growthJournal.js';
import { sourceKey, type Evidence } from '../../src/modules/content-library/storylines/aggregation.js';
import { lineId } from '../../src/modules/content-library/storylines/identity.js';
import { digest } from '../../src/modules/content-library/storylines/issues.js';

type Line = { raw: string; stable: string; project?: string; sources: string[] };
type Snapshot = { ws: string; state: GrowthState; lines: Line[]; generation: number };
// A follows discovery. B/C can translate references only for a one-to-one transition
// supported by surviving evidence. Never choose one child or inherit on title alone.
export function discover(ws: string, nodes: Evidence[], prior?: Snapshot): Snapshot {
  if (!ws || (prior && prior.ws !== ws)) throw Error('invalid workspace');
  const current = advanceDiscovery(nodes, prior?.state);
  const previous = new Map((prior?.lines ?? []).flatMap((l) => l.sources.map((s) => [s, l.stable] as const)));
  const oldLines = new Map(prior?.lines.map((l) => [l.stable, l]));
  const uses = new Map<string, number>();
  const generation = (prior?.generation ?? 0) + 1;
  const groups = current.lines.map((l) => {
    const sources = l.members.map((m) => sourceKey(m.node)).sort();
    const parents = [...new Set(sources.flatMap((s) => previous.get(s) ?? []))];
    for (const k of parents) uses.set(k, (uses.get(k) ?? 0) + 1);
    return { raw: lineId(ws, l.key), project: l.members[0]?.node.project, sources, parents };
  });
  const lines = groups.map(({ raw, project, sources, parents }) => {
    const parent = oldLines.get(parents[0]);
    const before = parent?.project;
    // Conservative trial policy. At least two retained members and the smaller
    // membership must be intact. Split/merge always requires new references.
    const shared = sources.filter((k) => previous.has(k)).length;
    const intact = parent && shared >= 2 && shared === Math.min(sources.length, parent.sources.length);
    const compatible = !before || before === project;
    const stable =
      compatible && intact && parents.length === 1 && uses.get(parents[0]) === 1
        ? parents[0]
        : digest([ws, generation, raw, sources]);
    return { raw, stable, project, sources };
  });
  return { ws, lines, state: current.state, generation };
}

// Verified natural reference only: issuer, order, deliverable, batch. No fuzzy union.
type Base = {
  id: string;
  ws: string;
  meeting: string;
  known: number;
  day?: number;
  hidden?: boolean;
  withdrawn?: number;
  project?: string;
  reference?: [string, string, string, string];
};
export type Entry = Base & { kind: 'commitment' | 'decision'; owner?: string };
export type Event = Base & {
  kind: 'transfer' | 'complete' | 'cancel' | 'reopen' | 'progress';
  target?: string;
  from?: string;
  to?: string;
  proof: 'verified' | 'proposed' | 'missing' | 'contradiction';
};
const ref = (x: Base) => (x.reference?.every((v) => v.trim()) ? digest([x.ws, ...x.reference]) : undefined);
const visible = (x: Base, ws: string, day: number, known: number) =>
  x.ws === ws &&
  !x.hidden &&
  x.known <= known &&
  (x.day ?? x.known) <= day &&
  (x.withdrawn === undefined || x.withdrawn > known);
function unique<T extends Base>(rows: T[]) {
  const ids = new Map<string, T>();
  for (const r of rows) {
    const old = ids.get(r.id);
    if (old && digest(old) !== digest(r)) throw Error('inconsistent source');
    ids.set(r.id, r);
  }
  return [...ids.values()].sort((a, b) => a.known - b.known || a.id.localeCompare(b.id));
}

// The independent arm stores only opaque ID translations. Rebuild attributes
// exclusively from the visible prefix, including after withdrawal and restart.
export function remember(
  ws: string,
  items: Entry[],
  events: Event[],
  day: number,
  known: number,
  index = new Map<string, string>(),
) {
  const active = unique(items.filter((i) => visible(i, ws, day, known)));
  const changes = unique(events.filter((e) => visible(e, ws, day, known) && e.proof === 'verified'));
  const documents = new Map<string, Entry[]>();
  for (const i of active) {
    const k = ref(i) ?? digest([ws, i.kind, i.id]);
    const group = documents.get(k) ?? [];
    group.push(i);
    documents.set(k, group);
  }
  const groups = [...documents].flatMap(([key, entries]) => {
    const projects = new Set(entries.flatMap((e) => e.project ?? []));
    return projects.size <= 1
      ? [{ key, entries, conflict: false }]
      : entries.map((i) => ({ key: digest([ws, i.kind, i.id]), entries: [i], conflict: true }));
  });
  return groups.map(({ key, entries, conflict }) => {
    const first = entries[0];
    const sources = entries.map((i) => i.id);
    const project = entries.find((i) => i.project)?.project;
    const anchor = digest([ws, first.kind, first.id]);
    const pointers = [key, ...entries.map((i) => digest([ws, i.kind, i.id]))];
    // An explicit correction to a different order breaks the previous alias.
    const existing = new Set(
      pointers.flatMap((k) => {
        const knownRef = index.get('ref:' + k);
        if (ref(first) && knownRef && knownRef !== key) return [];
        return index.get(k) ?? [];
      }),
    );
    const independent = existing.size === 1 ? [...existing][0] : digest(['work', key, anchor]);
    const applied: string[] = [];
    const owners = new Set(entries.flatMap((e) => e.owner ?? []));
    conflict ||= owners.size > 1 || existing.size > 1;
    if (!conflict)
      for (const p of pointers) {
        index.set(p, independent);
        if (ref(first)) index.set('ref:' + p, key);
      }
    let owner = owners.size === 1 ? (first.owner ?? [...owners][0]) : undefined;
    let state = 'open';
    const relevant = changes.filter((e) => {
      if (conflict || (e.project && e.project !== project)) return false;
      if (e.reference && (!ref(e) || ref(e) !== key)) return false;
      if (e.target && !sources.includes(e.target)) return false;
      return (
        !!(e.target || ref(e)) && (e.day ?? e.known) >= Math.min(...entries.map((x) => x.day ?? x.known))
      );
    });
    const days = [...new Set(relevant.map((e) => e.day ?? e.known))].sort((a, b) => a - b);
    for (const date of days) {
      const at = relevant.filter((e) => (e.day ?? e.known) === date);
      const transfers = at.filter((e) => e.kind === 'transfer');
      if (
        state === 'open' &&
        transfers.length === 1 &&
        owner &&
        transfers[0].from === owner &&
        transfers[0].to
      ) {
        owner = transfers[0].to;
        applied.push(transfers[0].id);
      }
      const lifecycle = at.filter((e) => e.kind !== 'transfer' && e.kind !== 'progress');
      if (lifecycle.length !== 1) continue;
      const change = lifecycle[0];
      if (change.kind === 'reopen' && state !== 'open') state = 'open';
      else if (change.kind === 'complete' && state === 'open') state = 'done';
      else if (change.kind === 'cancel' && state === 'open') state = 'cancelled';
      else continue;
      applied.push(change.id);
    }
    return {
      anchor,
      independent,
      reference: conflict ? undefined : ref(first),
      project,
      sources,
      owner,
      state,
      applied,
      conflict,
    };
  });
}
