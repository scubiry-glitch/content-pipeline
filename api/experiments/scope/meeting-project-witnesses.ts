import { witnessIndex, type WitnessInput } from '../../src/modules/meeting-notes/scope/projectWitnesses.js';
import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';

export function witnessStudy(input: WitnessInput, base: Record<'first' | 'back', Proposal[]>) {
  const grade = { ...input, roots: new Set<string>() };
  const retrieve = witnessIndex(input);
  const original = retrieve(true);
  function pass(first: boolean) {
    const candidates = first ? original : retrieve(false);
    const baseline = { name: 'baseline', rows: base[first ? 'first' : 'back'] };
    const previous = freezeStack(grade, [baseline], first);
    function compare(
      name: Exclude<keyof (typeof candidates)[number], 'meeting' | 'distinct' | 'staged' | 'comparable'>,
    ) {
      const rows = candidates.flatMap((c) => {
        const scope = c[name];
        return scope ? [{ meeting: c.meeting, scope }] : [];
      });
      const all = freezeStack(grade, [{ name, rows }], first);
      const { kept, score, frozen } = freezeStack(grade, [baseline, { name, rows }], first);
      const accepted = frozen[1];
      const manual = new Set(
        input.refs.filter((r) => r.kind === 'project' && r.confirmed).map((r) => r.meetingId),
      );
      const audited = new Map([...accepted.gain].filter(([id]) => manual.has(id)));
      return {
        standalone: all.score(all.kept).project,
        overlap: accepted.overlap,
        disagree: accepted.disagree,
        gain: score(accepted.gain),
        confirmed: score(audited).project,
        covered: kept.size,
      };
    }
    return {
      sources: {
        ran: candidates.length,
        staged: candidates.filter((x) => x.staged).length,
        distinct: candidates.filter((x) => x.distinct).length,
        noProject: candidates.filter((x) => x.distinct && !x.comparable).length,
        different: candidates.filter((x) => x.comparable && !x.split).length,
        same: candidates.filter((x) => x.split).length,
      },
      baseline: previous.score(previous.kept),
      three: compare('three'),
      body: compare('body'),
      decision: compare('decision'),
      commitment: compare('commitment'),
      both: compare('both'),
      reverse: compare('reverse'),
      paired: compare('paired'),
      independent: compare('independent'),
      reciprocal: compare('reciprocal'),
      split: compare('split'),
      splitReciprocal: compare('splitReciprocal'),
      stable: compare('stable'),
    };
  }
  // Diagnostic only. Never feed posthoc source labels to a first-pass layer.
  const missing = new Set(original.filter((c) => c.distinct && !c.comparable).map((c) => c.meeting));
  const delayed = retrieve('laterLabels').filter((c) => missing.has(c.meeting));
  const rows = delayed.flatMap((c) => (c.split ? [{ meeting: c.meeting, scope: c.split }] : []));
  const check = freezeStack(grade, [{ name: 'laterLabels', rows }], false);
  return {
    laterLabels: {
      missing: missing.size,
      stillMissing: delayed.filter((c) => !c.comparable).length,
      disagree: delayed.filter((c) => c.comparable && !c.split).length,
      agree: rows.length,
      project: check.score(check.kept).project,
    },
    total: input.docs.filter((d) => d.workspace === input.workspace).length,
    first: pass(true),
    back: pass(false),
  };
}
