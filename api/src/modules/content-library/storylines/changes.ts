import { assembleIssues, digest, type LineFact, type LineIssue } from './issues.js';

export const withdrawn = (f: Pick<LineFact, 'state'>) =>
  ['retracted', 'withdrawn', 'cancelled', 'canceled', 'dropped'].includes(f.state ?? '');
export const complete = (f: Pick<LineFact, 'state'>) =>
  ['done', 'completed', 'fulfilled', 'closed', 'resolved'].includes(f.state ?? '');
const when = (v?: string | null) => (v && Number.isFinite(Date.parse(v)) ? Date.parse(v) : 0);
const day = 86400000;
export function summarizeLine(
  input: LineFact[],
  now: Date,
  since?: string,
  staleDays = 30,
  matcher?: import('./issueGrouping.js').IssueMatcher,
) {
  const units = assembleIssues(input, matcher?.boundary);
  const issues: LineIssue[] = matcher?.group(units) ?? units;
  const facts = issues.flatMap((i) => i.facts);
  const replaced = new Set(
    facts.filter((f) => f.kind === 'decision' && !withdrawn(f) && f.supersedes).map((f) => f.supersedes),
  );
  const current = facts.filter(
    (f) =>
      f.kind === 'decision' &&
      !withdrawn(f) &&
      f.state !== 'superseded' &&
      !f.sources.some((s) => replaced.has(s.id)),
  );
  const attention = facts.flatMap((f) => {
    if (complete(f) || withdrawn(f)) return [];
    const reasons: string[] = [];
    if (f.kind === 'question') reasons.push('pending');
    if (f.kind === 'tension' || f.kind === 'counterfactual') reasons.push('disagreement');
    if (f.kind === 'risk') reasons.push('risk');
    if (f.kind === 'commitment') {
      if (when(f.due) && when(f.due) < now.getTime()) reasons.push('overdue');
      if (!f.owner) reasons.push('unowned');
      if (f.state === 'at_risk' || f.state === 'slipped') reasons.push('risk');
    }
    return reasons.length ? [{ ...f, reasons }] : [];
  });
  const events = facts
    .flatMap((f) =>
      f.sources.map((s, i) => {
        const dated = when(s.at),
          updated = when(s.updated);
        const type = i
          ? 'repeat'
          : withdrawn(s)
            ? 'withdrawn'
            : complete(s)
              ? 'completed'
              : s.kind === 'decision' && s.supersedes
                ? 'replaced'
                : updated > dated && dated && dated <= when(since)
                  ? 'backfill'
                  : 'added';
        const time = ['withdrawn', 'completed', 'backfill'].includes(type) ? Math.max(dated, updated) : dated;
        return { id: s.id, kind: s.kind, type, time, at: time ? new Date(time).toISOString() : null };
      }),
    )
    .sort((a, b) => b.time - a.time || a.id.localeCompare(b.id));
  const last = events.find((e) => e.type !== 'repeat' && e.type !== 'backfill' && e.time <= now.getTime());
  const open = facts.some(
    (f) => ['commitment', 'question'].includes(f.kind) && !withdrawn(f) && !complete(f),
  );
  const stalled = Boolean(open && last?.time && now.getTime() - last.time >= day * staleDays);
  const changes = since ? events.filter((e) => e.time > when(since) && e.time <= now.getTime()) : [];
  const evidenceVersion = digest(
    facts.map((f) => [f.identity, f.sources.map((s) => [s.id, s.at, s.updated, s.meetingId, s.anchors])]),
  );
  const version = matcher
    ? digest([evidenceVersion, issues.map((i) => [i.key, i.facts.map((f) => f.identity), i.basis])])
    : evidenceVersion;
  const currentIds = new Set(current.map((f) => f.id));
  const tracked = issues.map((issue) => {
    const sources = issue.facts.flatMap((f) => f.sources);
    const meetingCount = new Set(sources.flatMap((s) => (s.meetingId ? [s.meetingId] : []))).size;
    const decisions = sources.filter((s) => s.kind === 'decision');
    const evolution =
      meetingCount > 1 && decisions.length
        ? {
            meetingCount,
            currentIds: decisions
              .filter((s) => currentIds.has(s.id))
              .map((s) => s.id)
              .sort(),
            replacedIds: decisions
              .filter((s) => s.state === 'superseded' || replaced.has(s.id))
              .map((s) => s.id)
              .sort(),
          }
        : undefined;
    return { ...issue, evolution };
  });
  return { issues: tracked, version, current, attention, changes, stalled, lastChange: last?.at ?? null };
}
