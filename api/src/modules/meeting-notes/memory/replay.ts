import type { DatabaseAdapter } from '../types.js';
import { readFrames } from './read.js';
import { projectMemory, type Frame } from './projection.js';

// Compare only AFTER selecting candidates. Model-generated relations are retrieval references, not labels.
export async function replayBusinessMemory(db: DatabaseAdapter, ws: string) {
  const input = await readFrames(db, ws, null);
  if (!input) throw Error('no snapshot');
  const { snapshot: loadSnapshot } = input;
  const frames = loadSnapshot().sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  function measure(strict: boolean) {
    const totals = {
      meetings: 0,
      withCandidates: 0,
      candidates: 0,
      ambiguous: 0,
      fromReport: 0,
      fromStory: 0,
      refs: 0,
      available: 0,
      hits: 0,
      actionOnly: 0,
      actionOnlyHits: 0,
      addedHits: 0,
      lostHits: 0,
      noVersion: 0,
      manualRefs: 0,
      quoteHits: 0,
      terminalRefs: 0,
      clipped: 0,
    };
    for (const target of frames) {
      const snapshot = strict ? loadSnapshot(target.known) : frames;
      const history = snapshot
        .filter((f) => f.at < target.at && f.at >= target.at - 180 * 86400000)
        .slice(-119);
      const availableVersion = !strict || snapshot.some((f) => f.id === target.id);
      if (!availableVersion) totals.noVersion++;
      const current: Frame = {
        ...target,
        turns: availableVersion ? target.turns : [],
        events: [],
        known: strict ? target.known : Infinity,
        ...(strict ? { people: [], projects: [], entities: [], actions: [] } : {}),
      };
      const control = projectMemory(current, history, 8, 'actionOnly');
      totals.actionOnly += control.items.length;
      const result = projectMemory(current, history);
      totals.meetings++;
      if (result.more) totals.clipped++;
      if (result.items.length) totals.withCandidates++;
      for (const item of result.items) {
        totals.candidates++;
        if (item.ambiguous) totals.ambiguous++;
        if (item.via === 'report') totals.fromReport++;
        if (item.via === 'storyline') totals.fromStory++;
        if (!(item.at < target.at) || item.history.some((h) => h.at >= target.at))
          throw Error('future evidence');
      }
      for (const ref of target.events.filter((e) => e.status === 'active')) {
        totals.refs++;
        if (ref.human) totals.manualRefs++;
        if (ref.rel === 'completes' || ref.rel === 'cancels') totals.terminalRefs++;
        if (history.some((h) => h.actions.some((a) => a.id === ref.id))) totals.available++;
        const match = result.items.find((x) => x.id === ref.id);
        const baseline = control.items.some((x) => x.id === ref.id);
        if (baseline) totals.actionOnlyHits++;
        if (!match && baseline) totals.lostHits++;
        if (!match) continue;
        if (!baseline) totals.addedHits++;
        totals.hits++;
        if (ref.quote && match.current.some((l) => l.turn === ref.turn && l.text.includes(ref.quote)))
          totals.quoteHits++;
      }
    }
    return totals;
  }
  return {
    truncated: input.truncated,
    actions: frames.flatMap((f) => f.actions).length,
    lines: frames.flatMap((f) => f.actions).filter((a) => a.line).length,
    observed: measure(true),
    chronological: measure(false),
  };
}
