import type { WorkSample } from '../../src/modules/meeting-notes/scope/projectResidual.js';
type Example = WorkSample['examples'][number];
type Fit = WorkSample['fit'];

// Test an unnamed activity against independent registration batches.
// Omit all examples registered in the same UTC hour together, refitting the
// predictor on each remainder. Never supply a target label or its timestamp.
export function stableWork(
  project: string,
  examples: Example[],
  decision: Float64Array,
  commitment: Float64Array,
  fit: Fit,
) {
  const usable = examples.filter((e) => e.day && e.batch);
  const batches = new Set(usable.map((e) => e.batch));
  if (!project || batches.size < 2) return false;
  for (const batch of batches) {
    const rest = usable.filter((e) => e.batch !== batch);
    if (new Set(rest.map((e) => e.id)).size < 2) return false;
    const indices = rest.map((e) => e.j);
    for (const q of [decision, commitment]) {
      const weights = fit(indices, q);
      if (weights.length !== rest.length) return false;
      const votes = new Map<string, number>(),
        days = new Set<string>();
      for (const [i, e] of rest.entries()) {
        const weight = weights[i];
        if (!Number.isFinite(weight)) return false;
        votes.set(e.id, (votes.get(e.id) ?? 0) + weight);
        if (e.id === project && weight > 0 && q[e.j] > 0) days.add(e.day);
      }
      const lead = votes.get(project) ?? 0;
      if (
        days.size < 2 ||
        lead <= 0 ||
        [...votes].some(([id, total]) => id !== project && lead - total <= 1e-8)
      )
        return false;
    }
  }
  return true;
}
export function compareWork(x: WorkSample) {
  const decision = x.choose(x.decision),
    commitment = x.choose(x.commitment);
  const agreement = decision && decision === commitment ? decision : undefined;
  const batchStable =
    agreement && stableWork(agreement, x.examples, x.decision, x.commitment, x.fit) ? agreement : undefined;
  return { decision, commitment, agreement, batchStable };
}

// Use only jointly answered cases with a unique, visible reference. A conflict
// with that reference is a proxy, not an adjudicated misclassification.
export function errorPairs(
  rows: { meeting: string; decision?: string; commitment?: string }[],
  refs: { meetingId: string; scopeId: string }[],
) {
  const labels = new Map<string, Set<string>>();
  for (const r of refs)
    labels.set(r.meetingId, (labels.get(r.meetingId) ?? new Set<string>()).add(r.scopeId));
  const out = {
    total: 0,
    bothRight: 0,
    decisionOnlyWrong: 0,
    commitmentOnlyWrong: 0,
    bothWrong: 0,
    sameWrong: 0,
    noReference: 0,
    ambiguous: 0,
  };
  for (const { meeting, decision, commitment } of rows) {
    if (!decision || !commitment) continue;
    const actual = labels.get(meeting);
    if (!actual) {
      out.noReference++;
      continue;
    }
    if (actual.size !== 1) {
      out.ambiguous++;
      continue;
    }
    out.total++;
    if (actual.has(decision)) out[actual.has(commitment) ? 'bothRight' : 'commitmentOnlyWrong']++;
    else if (actual.has(commitment)) out.decisionOnlyWrong++;
    else {
      out.bothWrong++;
      if (decision === commitment) out.sameWrong++;
    }
  }
  return out;
}
