import type { BusinessEdge } from '../../meeting-notes/index.js';
import { digest, type LineFact } from '../storylines/issues.js';
import { complete, withdrawn } from '../storylines/changes.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import type { KnowledgeProjection } from './projection.js';
import { readBoard } from './storylineBoard.js';

type Thread = { lineId: string; label: string; facts: LineFact[] };
const key = (f: LineFact) => f.kind + ':' + f.id;
const byTime = (a: LineFact, b: LineFact) =>
  (b.at ?? '').localeCompare(a.at ?? '') || key(a).localeCompare(key(b));
const changeTypes = new Set([
  'progresses',
  'completes',
  'cancels',
  're_raises',
  'resolves',
  'falsifies',
  'confirms',
  'supersedes',
  'reaffirms',
  'based_on',
]);
export const actionable = (f: Pick<LineFact, 'kind' | 'state'>) =>
  ['decision', 'commitment', 'question'].includes(f.kind) &&
  !complete(f) &&
  !withdrawn(f) &&
  f.state !== 'superseded';

// A line groups related discussion. Only an anchored active edge establishes a
// change to a specific item. Never union two lines on a shared word or meeting.
export function focusThreads(
  lines: Thread[],
  unassigned: LineFact[],
  edges: BusinessEdge[],
  families: ReadonlyMap<string, string> = new Map(),
  blocked: ReadonlySet<string> = new Set(),
) {
  const independent = (id: string) => families.get(id) ?? id;
  const usable = (f: LineFact) => !!f.meetingId && !blocked.has(key(f)) && !!f.text?.trim();
  const reports = new Map<string, Map<string, BusinessEdge>>();
  for (const e of edges) {
    if (
      !e.cross ||
      e.status !== 'active' ||
      !e.turn ||
      !changeTypes.has(e.rel) ||
      blocked.has(e.to) ||
      (e.from && blocked.has(e.from))
    )
      continue;
    if (!reports.has(e.to)) reports.set(e.to, new Map());
    reports.get(e.to)!.set(JSON.stringify([e.meetingId, e.from, e.rel, e.turn]), e);
  }
  function summarize(line: Thread, standalone = false) {
    const facts = [...new Map(line.facts.filter(usable).map((f) => [key(f), f])).values()].sort(byTime);
    if (!facts.length) return [];
    const keys = new Set(facts.map(key));
    const events = facts.flatMap((f) =>
      [...(reports.get(key(f))?.values() ?? [])].filter(
        (e) => independent(e.meetingId) !== independent(f.meetingId!) && (!e.from || keys.has(e.from)),
      ),
    );
    events.sort(
      (a, b) =>
        b.at.localeCompare(a.at) ||
        a.meetingId.localeCompare(b.meetingId) ||
        a.rel.localeCompare(b.rel) ||
        a.to.localeCompare(b.to),
    );
    const meetings = new Set([
      ...facts.map((f) => independent(f.meetingId!)),
      ...events.map((e) => independent(e.meetingId)),
    ]).size;
    if (meetings < 2 || (standalone && !events.length)) return [];
    const current = facts.filter(actionable);
    const workMeetings = new Set(current.map((f) => independent(f.meetingId!))).size;
    const primary = events.length > 0 || (meetings >= 3 && current.length > 0);
    const score = Number(!!events.length) * 100 + Math.min(6, workMeetings) * 5 + Math.min(10, meetings);
    const latest = [events[0]?.at, facts[0].at].filter(Boolean).sort().at(-1);
    return [
      {
        id: line.lineId,
        label: line.label,
        basis: events.length ? 'relation' : 'discussion',
        primary,
        meetings,
        score,
        latest,
        facts: facts.map((f) => ({
          id: f.id,
          kind: f.kind,
          text: f.text,
          meetingId: f.meetingId,
          at: f.at,
          turn: f.anchors?.[0],
          state: f.state,
          owner: f.owner,
          due: f.due,
        })),
        events: events.map(({ meetingId, turn, at, rel, to }) => ({ meetingId, turn, at, rel, to })),
      },
    ];
  }
  const assigned = new Set(lines.flatMap((l) => l.facts.map(key)));
  const groups = lines.flatMap((l) => summarize(l));
  // A report-only meeting can continue an old commitment even before a topic
  // has enough independent agenda evidence for discovery.
  for (const f of unassigned) {
    const k = key(f);
    if (assigned.has(k) || !reports.has(k)) continue;
    assigned.add(k);
    groups.push(...summarize({ lineId: 'fact-' + digest(k), label: f.text, facts: [f] }, true));
  }
  groups.sort(
    (a, b) =>
      Number(b.primary) - Number(a.primary) ||
      b.score - a.score ||
      (b.latest ?? '').localeCompare(a.latest ?? '') ||
      a.id.localeCompare(b.id),
  );
  return { items: groups.map(({ score, ...row }) => row), total: groups.length };
}

export async function readFocus(
  db: StorylineQueryClient,
  ws: string,
  p: KnowledgeProjection,
  scopeId?: string,
) {
  if (!p.growth) return { data: { items: [], total: 0 }, meta: p.meta([]) };
  const { visibleFamilies } = await import('../../meeting-notes/index.js');
  // Full visible set before ranking. No online embedding or writes on GET.
  const { data, meta } = await readBoard(
    db,
    ws,
    p,
    { scopeId, limit: Math.max(1, p.lines.length), offset: 0 },
    '',
  );
  const lines = data.items.map((l) => ({
    lineId: l.lineId,
    label: l.label,
    facts: l.issues.flatMap((i) => i.facts.flatMap((f) => f.sources)),
  }));
  const edges = [
    ...data.items.flatMap((l) => l.brief?.events ?? []),
    ...(data.unassignedBrief?.events ?? []),
  ];
  const ids = new Set(
    [...lines.flatMap((l) => l.facts), ...data.unassigned].flatMap((f) => f.meetingId ?? []),
  );
  for (const e of edges) ids.add(e.meetingId);
  const families = await visibleFamilies(db, ws, [...ids]);
  const blocked = new Set([...p.issueHints].filter(([, hint]) => hint.blocked).map(([k]) => k));
  for (const f of [...lines.flatMap((l) => l.facts), ...data.unassigned]) {
    if (!f.meetingId || !families.has(f.meetingId) || !p.issueHints.has(key(f))) blocked.add(key(f));
  }
  return {
    data: focusThreads(
      lines,
      data.unassigned,
      edges.filter((e) => families.has(e.meetingId)),
      families,
      blocked,
    ),
    meta,
  };
}
