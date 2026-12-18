import { sourceKey, type AggregateLine, type Evidence } from './aggregation.js';
import { discoverLines } from './discovery.js';
import type { StorylineQueryClient } from './repository.js';

type Entry = { meeting: string; position: number; active: boolean; assignments: [string, string | null][] };
export type GrowthState = Map<string, Entry>;

// 历史记录只决定处理次序，不能恢复已经失效的来源或覆盖人工排除。
export function advanceDiscovery(
  nodes: Evidence[],
  previous: GrowthState = new Map(),
  subjects = new Map<string, string>(),
) {
  const positions = arrivalPositions(nodes, previous);
  const lines = discoverLines(nodes, subjects, positions);
  return { lines, ...growthDelta(nodes, previous, positions, lines) };
}

export function arrivalPositions(nodes: Evidence[], previous: GrowthState) {
  let last = 0;
  for (const e of previous.values()) last = Math.max(last, e.position);
  const arrivals = new Map<string, string>();
  for (const n of nodes)
    if (n.meetingId && !n.projectConflict) arrivals.set(n.meetingId, n.ingestedAt ?? n.at ?? '');
  const positions = new Map<string, number>();
  for (const [meeting] of [...arrivals].sort(([a, x], [b, y]) => x.localeCompare(y) || a.localeCompare(b))) {
    const prior = previous.get(meeting);
    positions.set(meeting, prior?.active ? prior.position : ++last);
  }
  return positions;
}

// Log the final visible ownership after editorial changes. A routing hit is not
// a withdrawal, and overlapping lines must not silently pick a winner.
export function growthDelta(
  nodes: Evidence[],
  previous: GrowthState,
  positions: Map<string, number>,
  lines: AggregateLine[],
) {
  const state = new Map(previous);
  const owners = new Map<string, Set<string>>();
  for (const line of lines)
    for (const { node } of line.members) {
      const key = sourceKey(node);
      if (!owners.has(key)) owners.set(key, new Set());
      owners.get(key)!.add(line.key);
    }
  const current = new Map<string, Entry>();
  for (const [meeting, position] of positions)
    current.set(meeting, { meeting, position, active: true, assignments: [] });
  for (const [key, n] of new Map(nodes.map((n) => [sourceKey(n), n])))
    if (n.meetingId && !n.projectConflict)
      for (const owner of [...(owners.get(key) ?? [null])].sort())
        current.get(n.meetingId)!.assignments.push([key, owner]);
  for (const [id, e] of previous)
    if (e.active && !current.has(id)) current.set(id, { ...e, active: false, assignments: [] });
  const changes = [];
  for (const [id, e] of current) {
    e.assignments.sort(([a], [b]) => a.localeCompare(b));
    const old = previous.get(id);
    if (old?.active === e.active && JSON.stringify(old.assignments) === JSON.stringify(e.assignments))
      continue;
    state.set(id, e);
    const currentPairs = new Set(e.assignments.map((pair) => JSON.stringify(pair)));
    const changed = old?.assignments.some(
      (pair) => pair[1] !== null && !currentPairs.has(JSON.stringify(pair)),
    );
    const reason = !e.active
      ? 'withdrawn'
      : !old
        ? 'first-seen'
        : !old.active
          ? 'restored'
          : changed
            ? 'review-required'
            : 'recomputed';
    changes.push({ ...e, reason });
  }
  return { state, changes };
}

export async function readGrowthState(db: StorylineQueryClient, ws: string, scope: string | null) {
  const state: GrowthState = new Map();
  const ready = (await db.query("SELECT to_regclass('cl_storyline_growth_events') IS NOT NULL AS installed"))
    .rows[0]?.installed;
  if (!ready) return state;
  const { rows } = await db.query(
    `SELECT DISTINCT ON(meeting_id) meeting_id AS meeting,position,active,assignments
 FROM cl_storyline_growth_events WHERE workspace_id=$1 AND scope_id IS NOT DISTINCT FROM $2::uuid
 ORDER BY meeting_id,event_id DESC`,
    [ws, scope],
  );
  for (const row of rows) state.set(row.meeting, { ...row, position: Number(row.position) });
  return state;
}
