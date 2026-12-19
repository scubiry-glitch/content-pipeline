import { feedbackFreeReport } from '../../scripts/knowledge/meeting-feedback-free.js';

type Input = Parameters<typeof feedbackFreeReport>[0];
type Load = Parameters<typeof feedbackFreeReport>[1];
// First full Sydney day after the development replay (bc225979).
const cutoff = '2026-12-17T13:00:00.000Z';

// Select the scoring cohort only. Predictions already used the full eligible
// history, with the same evidence clocks as the feedback-free baseline.
export async function unseenReport(x: Input, load: Load, beforeExclusions: Input['docs'] = x.docs) {
  const visible = x.docs.filter((d) => d.workspace === x.workspace);
  const family = (d: Input['docs'][number]) => d.family || d.id;
  const isNew = (d: Input['docs'][number]) => Date.parse(d.when) >= Date.parse(cutoff);
  const prior = new Set(beforeExclusions.filter((d) => d.workspace === x.workspace && !isNew(d)).map(family));
  const arrivals = visible.filter(isNew);
  const docs = arrivals.filter((d) => !prior.has(family(d)));
  const cohort = await feedbackFreeReport({ ...x, docs }, load);
  return {
    cutoff,
    visible: visible.length,
    undated: visible.filter((d) => !Number.isFinite(Date.parse(d.when))).length,
    arrivals: arrivals.length,
    priorCopies: arrivals.length - docs.length,
    families: new Set(docs.map(family)).size,
    // Existing scope bindings and vetoes do not establish independent truth.
    confirmedMisbindings: null,
    ...cohort,
  };
}
