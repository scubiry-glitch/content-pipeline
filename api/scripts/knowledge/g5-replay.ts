import { discover } from './g5-memory.js';
import { sourceKey, type Evidence } from '../../src/modules/content-library/storylines/aggregation.js';
import type { BusinessEdge } from '../../src/modules/meeting-notes/index.js';

export const point = (n: Evidence) => (n.kind === 'meeting_signal' ? n.signalType : 'question') + ':' + n.id;
function grams(n: Evidence) {
  const words =
    n.title
      .normalize('NFKC')
      .toLowerCase()
      .slice(0, 200)
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.flatMap((w) => [...w].slice(1).map((_, i) => w.slice(i, i + 2))));
}
// Compare three prior titles with and without line preference. No training or labels.
export function rank(query: Evidence, prefix: Evidence[], line: Set<string>) {
  const q = grams(query);
  if (!query.at || query.projectConflict) return [];
  return prefix
    .flatMap((n) => {
      if (
        !n.at ||
        n.at >= query.at! ||
        n.meetingId === query.meetingId ||
        n.projectConflict ||
        n.project !== query.project
      )
        return [];
      const words = grams(n);
      const common = [...words].filter((x) => q.has(x)).length;
      const same = line.has(sourceKey(n));
      return same || common
        ? [{ key: point(n), score: Number(same) + common / (words.size + q.size || 1) }]
        : [];
    })
    .sort((a, b) => b.score - a.score || a.key.localeCompare(b.key))
    .slice(0, 3)
    .map((c) => c.key);
}
type Frame = ReturnType<typeof discover>;
const index = (s?: Frame) => new Map(s?.lines.flatMap((l) => l.sources.map((k) => [k, l] as const)));
function delta(before: Frame | undefined, after: Frame) {
  const next = index(after);
  let shared = 0,
    rawChanged = 0,
    stableChanged = 0,
    lost = 0;
  for (const [id, a] of index(before)) {
    const b = next.get(id);
    if (!b) {
      lost++;
      continue;
    }
    shared++;
    if (a.raw !== b.raw) rawChanged++;
    if (a.stable !== b.stable) stableChanged++;
  }
  return { shared, rawChanged, stableChanged, lost };
}
export function measure(
  ws: string,
  nodes: Evidence[],
  meetings: string[],
  edges: BusinessEdge[],
  projectMeetings = new Set<string>(),
) {
  const pairs = { total: 0, comparable: 0, inLine: 0, plain: 0, withLine: 0 };
  const targets = new Map<string, Set<string>>();
  for (const e of edges)
    if (e.cross && e.status === 'active' && e.from) {
      const set = targets.get(e.from) ?? new Set<string>();
      if (!set.has(e.to)) pairs.total++;
      set.add(e.to);
      targets.set(e.from, set);
    }
  let prev: Frame | undefined;
  let blind: Frame | undefined;
  const drift = { shared: 0, rawChanged: 0, stableChanged: 0, lost: 0 };
  const prefix: Evidence[] = [];
  const recent = { meetings: 0, nodes: 0, comparable: 0, inLine: 0, plain: 0, withLine: 0 };
  const seen = new Set<string>();
  for (const meeting of meetings) {
    const today = nodes.filter((n) => n.meetingId === meeting);
    const tail = seen.size >= Math.floor(meetings.length * 0.8);
    const before = { ...pairs };
    prefix.push(...today);
    seen.add(meeting);
    const frame = discover(ws, prefix, prev);
    const diff = delta(prev, frame);
    for (const k of Object.keys(diff) as (keyof typeof diff)[]) drift[k] += diff[k];
    prev = frame;
    // Remove all cross-meeting predecessors in every prefix, including historical ones.
    blind = discover(
      ws,
      prefix.map(({ predecessors, ...node }) => node),
      blind,
    );
    const owners = index(blind);
    const byPoint = new Map(prefix.map((n) => [point(n), n]));
    for (const q of today) {
      const group = new Set(owners.get(sourceKey(q))?.sources ?? []);
      for (const id of targets.get(point(q)) ?? []) {
        const other = byPoint.get(id);
        if (
          !other?.at ||
          !q.at ||
          other.at >= q.at ||
          !other.meetingId ||
          other.meetingId === meeting ||
          !seen.has(other.meetingId) ||
          other.projectConflict ||
          q.projectConflict ||
          other.project !== q.project
        )
          continue;
        pairs.comparable++;
        if (group.has(sourceKey(other))) pairs.inLine++;
        if (rank(q, prefix, new Set()).includes(id)) pairs.plain++;
        if (rank(q, prefix, group).includes(id)) pairs.withLine++;
      }
    }
    if (tail) {
      recent.meetings++;
      recent.nodes += today.length;
      for (const k of ['comparable', 'inLine', 'plain', 'withLine'] as const)
        recent[k] += pairs[k] - before[k];
    }
  }
  if (!prev) throw Error('empty snapshot');
  // Mask only project hints and restore them in memory. Never relax visibility or reintroduce conflicts.
  const bare = discover(
    ws,
    prefix.map(({ project, projectName, ...n }) => n),
  );
  const restored = discover(ws, prefix, bare);
  const owners = index(prev);
  const commitments = prefix.filter((n) => n.kind === 'meeting_signal' && n.signalType === 'commitment');
  // A meeting can appear in several project histories. Count each commitment once,
  // without assigning the meeting's project to the individual delivery.
  const listed = commitments.filter((n) => n.meetingId && projectMeetings.has(n.meetingId));
  return {
    projectHistory: {
      meetings: meetings.filter((id) => projectMeetings.has(id)).length,
      commitments: listed.length,
      offLine: listed.filter((n) => !owners.has(sourceKey(n))).length,
      conflict: listed.filter((n) => n.projectConflict).length,
    },
    meetings: meetings.length,
    nodes: prefix.length,
    lines: prev.lines.length,
    assigned: owners.size,
    commitments: commitments.length,
    offLineCommitments: commitments.filter((c) => !owners.has(sourceKey(c))).length,
    conflict: prefix.filter((n) => n.projectConflict).length,
    drift,
    projectStress: delta(bare, restored),
    pairs,
    recent,
  };
}
