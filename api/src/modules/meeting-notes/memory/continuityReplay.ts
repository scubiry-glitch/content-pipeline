import { manualProjects } from './study.js';
import { projectMemory, type Frame } from './projection.js';
import { locateReport } from './continuity.js';
import { readFrames } from './read.js';
import { projectReach } from './questions.js';
import type { DatabaseAdapter } from '../types.js';

// No meeting identifiers, labels, titles or excerpts leave the replay.
export function compareContinuity(frames: Frame[], ws: string, asOf?: (date: number) => Frame[]) {
  const visible = frames.filter((f) => f.ws === ws);
  const init = () => ({
    meetings: 0,
    candidates: 0,
    reportMeetings: 0,
    withReports: 0,
    matchedReport: 0,
    withBackground: 0,
    backgroundMeetings: 0,
    withAny: 0,
    withIntermediate: 0,
    basedOn: 0,
    reaffirmed: 0,
    replaced: 0,
    sameTask: 0,
    relatedReports: 0,
    sameLine: 0,
    directCitations: 0,
    distinctReports: 0,
    backgroundCitations: 0,
    traceFailures: 0,
    ambiguous: 0,
    hits: 0,
  });
  const before = init(),
    after = init();
  const out = {
    meetings: visible.length,
    unavailable: 0,
    refs: 0,
    addedHits: 0,
    lostHits: 0,
    addedCandidates: 0,
    removedCandidates: 0,
    before,
    after,
  };
  const distinct = [new Set<string>(), new Set<string>()];
  for (const target of visible) {
    const available = asOf ? asOf(target.known).filter((f) => f.ws === ws) : visible;
    if (!available.some((f) => f.id === target.id)) {
      out.unavailable++;
      continue;
    }
    const prior = available
      .filter((f) => f.at < target.at)
      .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
      .slice(0, 119);
    const byId = new Map(prior.map((f) => [f.id, f]));
    const now = {
      ...target,
      known: asOf ? target.known : Infinity,
      events: [],
      links: [],
      ...(asOf ? { projects: [], entities: [], actions: [], people: [] } : {}),
    };
    const cards = [
      projectMemory(now, prior, 8, 'memory').items,
      projectMemory(now, prior, 8, 'continuous').items,
    ];
    const ids = cards.map((items) => new Set(items.map((x) => x.id)));
    out.addedCandidates += cards[1].filter((x) => !ids[0].has(x.id)).length;
    out.removedCandidates += cards[0].filter((x) => !ids[1].has(x.id)).length;
    for (const [index, s] of [before, after].entries()) {
      const items = cards[index];
      if (items.length) s.meetings++;
      if (items.some((x) => x.history.length)) s.reportMeetings++;
      if (items.some((x) => x.context?.length)) s.backgroundMeetings++;
      if (items.some((x) => x.history.length || x.context?.length)) s.withAny++;
      if (items.some((x) => x.history.length || x.context?.some((c) => c.at > x.at))) s.withIntermediate++;
      for (const x of items) {
        s.candidates++;
        if (x.ambiguous) s.ambiguous++;
        if (x.via === 'report') s.matchedReport++;
        if (x.history.length) s.withReports++;
        if (x.context?.length) s.withBackground++;
        for (const e of x.context ?? []) {
          s.backgroundCitations++;
          if (e.kind === 'based_on') s.basedOn++;
          if (e.kind === 'reaffirms') s.reaffirmed++;
          if (e.kind === 'supersedes') s.replaced++;
          if (e.kind === 'same_as') s.sameTask++;
          if (e.kind === 'related_report') s.relatedReports++;
          if (e.kind === 'storyline') s.sameLine++;
        }
        for (const e of x.history) {
          s.directCitations++;
          distinct[index].add(x.id + '/' + e.meetingId);
          if (e.at <= x.at) throw Error('Non-chronological progress');
        }
        for (const e of [...x.history, ...(x.context ?? [])]) {
          const source = byId.get(e.meetingId);
          if (
            !source ||
            source.ws !== ws ||
            source.at !== e.at ||
            source.at >= target.at ||
            source.group === target.group ||
            source.id === x.sourceId ||
            !source.turns[e.turn - 1]?.text.includes(e.quote)
          )
            s.traceFailures++;
        }
      }
      s.distinctReports = distinct[index].size;
    }
    // Outcomes revealed only after both candidate sets have been frozen.
    for (const e of target.events.filter((e) => e.status === 'active')) {
      out.refs++;
      const a = ids[0].has(e.id),
        b = ids[1].has(e.id);
      if (a) before.hits++;
      if (b) after.hits++;
      if (b && !a) out.addedHits++;
      if (a && !b) out.lostHits++;
    }
  }
  if (before.traceFailures || after.traceFailures) throw Error('Untraceable history');
  return out;
}
export async function auditContinuity(db: DatabaseAdapter, ws: string) {
  const input = await readFrames(db, ws, null);
  if (!input) throw Error('Missing snapshot');
  const frames = input.snapshot();
  const sources = { active: 0, original: 0, relocated: 0, missing: 0, conflictingProjects: 0 };
  for (const f of frames)
    for (const e of f.events) {
      if (e.rel !== 'progresses' || e.status !== 'active') continue;
      sources.active++;
      const citation = locateReport(f, e.refs);
      if (!citation) sources.missing++;
      else if (citation.relocated) sources.relocated++;
      else sources.original++;
      const old = frames.find((m) => m.actions.some((a) => a.id === e.id));
      if (old?.projects.length && f.projects.length && !old.projects.includes(f.projects[0]))
        sources.conflictingProjects++;
    }
  const manual = await manualProjects(db, ws, frames);
  return {
    truncated: input.truncated,
    actions: frames.reduce((n, x) => n + x.actions.length, 0),
    sources,
    chronological: compareContinuity(frames, ws),
    observed: compareContinuity(frames, ws, input.snapshot),
    projects: projectReach(frames, ws, manual, undefined, 'continuous'),
    observedProjects: projectReach(frames, ws, manual, input.snapshot, 'continuous'),
  };
}
