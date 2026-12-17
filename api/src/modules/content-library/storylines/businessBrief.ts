import type { BusinessEdge } from '../../meeting-notes/index.js';
import type { LineFact } from './issues.js';
import { complete, withdrawn } from './changes.js';

const key = (f: LineFact) => f.kind + ':' + f.id;
const time = (at?: string | null) => Date.parse(at ?? '') || 0;
const finished = (f: LineFact) => complete(f) || withdrawn(f);
const stamp = (e: BusinessEdge) => [e.meetingId, e.from, e.to, e.rel, e.status, e.turn].join('|');
const bridges = new Set(['implements', 'underpins', 'blocks', 'rejected_at', 'abstracted_from']);
const repeats = new Set(['same_as', 'reaffirms', 'reuses']);
const reviews = new Set([
  'progresses',
  'completes',
  'cancels',
  'resolves',
  're_raises',
  'confirms',
  'falsifies',
  'validates',
  'invalidates',
  'supersedes',
  'based_on',
]);

// 先固定全板可见集。按事项索引，只沿明确的本场关系回查一次，不按会议、人物或标题传递。
export function businessBriefs(
  byId: Map<string, LineFact>,
  edges: BusinessEdge[],
  now: Date,
  since?: string,
) {
  const related = new Map<string, BusinessEdge[]>();
  const add = (id: string, e: BusinessEdge) => {
    if (!related.has(id)) related.set(id, []);
    related.get(id)!.push(e);
  };
  for (const e of edges) {
    if (!byId.has(e.to) || (e.from && !byId.has(e.from)) || time(e.at) > now.getTime()) continue;
    add(e.to, e);
    if (e.from) add(e.from, e);
  }
  return (facts: (LineFact & { sources?: LineFact[] })[], currentIds?: Set<string>) => {
    const ids = new Set(facts.flatMap((f) => (f.sources ?? [f]).map(key)));
    const links = new Map<string, BusinessEdge>();
    for (const id of ids)
      for (const e of related.get(id) ?? []) {
        links.set(stamp(e), e);
        if (e.status !== 'active' || e.cross || !e.from || !bridges.has(e.rel) || e.to !== id) continue;
        for (const follow of related.get(e.from) ?? [])
          if (follow.cross && follow.to === e.from) links.set(stamp(follow), follow);
      }
    const events = [...links.values()].sort(
      (a, b) => time(b.at) - time(a.at) || stamp(a).localeCompare(stamp(b)),
    );
    const context = [...new Set(events.flatMap((e) => (e.from ? [e.from, e.to] : [e.to])))]
      .filter((k) => !ids.has(k))
      .map((k) => byId.get(k)!);
    const active = events.filter((e) => e.status === 'active');
    const repeated = new Set(active.filter((e) => repeats.has(e.rel)).map((e) => e.from));
    const ranked = [...facts].sort((a, b) => time(b.at) - time(a.at) || key(a).localeCompare(key(b)));
    const current = ranked.filter(
      (f) =>
        f.kind === 'decision' &&
        !finished(f) &&
        f.state !== 'superseded' &&
        (!currentIds || currentIds.has(f.id)),
    );
    const open = ranked.filter((f) => !finished(f));
    const due = (f: LineFact) => time(f.due) || Infinity;
    const priority = (f: LineFact) =>
      f.kind === 'commitment' && due(f) < now.getTime()
        ? 0
        : ['high', 'critical'].includes(f.severity ?? '') || ['at_risk', 'slipped'].includes(f.state ?? '')
          ? 1
          : f.kind === 'commitment'
            ? 2
            : 3;
    const urgent = (a: LineFact, b: LineFact) =>
      priority(a) - priority(b) || due(a) - due(b) || time(b.at) - time(a.at) || key(a).localeCompare(key(b));
    const next = open.filter((f) => ['commitment', 'question'].includes(f.kind)).sort(urgent);
    const blockers = open
      .filter(
        (f) =>
          ['risk', 'question', 'tension'].includes(f.kind) ||
          (f.kind === 'commitment' && (!f.owner || priority(f) < 2)),
      )
      .sort(urgent);
    const inWindow = (at: string | null) => time(at) > time(since) && time(at) <= now.getTime();
    const lastEvent = active.find((e) => reviews.has(e.rel))?.at;
    const change = active.find((e) => reviews.has(e.rel) && inWindow(e.at));
    // 用会议日期归档，录入时间不能使旧会议重新成为本期变化。
    const added = ranked.find(
      (f) =>
        ['decision', 'commitment', 'question'].includes(f.kind) &&
        !finished(f) &&
        f.state !== 'superseded' &&
        !repeated.has(key(f)) &&
        inWindow(f.at),
    );
    const latest =
      change && time(change.at) >= time(added?.at)
        ? change
        : added
          ? {
              to: key(added),
              at: added.at,
              meetingId: added.meetingId,
              turn: added.anchors?.[0],
              rel: added.supersedes ? 'replacement' : 'added',
            }
          : undefined;
    return {
      current: current.map(key),
      blockers: blockers.map(key),
      next: next.map(key),
      latest,
      lastEvent,
      events,
      context,
    };
  };
}
