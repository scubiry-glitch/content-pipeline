import { residualIndex } from '../../src/modules/meeting-notes/scope/projectResidual.js';
import type { LanguageInput } from '../../src/modules/meeting-notes/scope/projectLanguage.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

export function residualStudy(input: LanguageInput, base: Record<'first' | 'back', Proposal[]>) {
  const predict = residualIndex(input);
  const grade = { ...input, roots: new Set<string>() };
  function pass(first: boolean, held = false) {
    const results = predict(first, held);
    const start = { name: 'baseline', rows: base[first ? 'first' : 'back'] };
    const baseline = freezeStack(grade, [start], first);
    const refs = baseline.refs.filter((r) => r.kind === 'project');
    const manual = new Set(refs.filter((r) => r.confirmed).map((r) => r.meetingId));
    const bucket = () => ({
      total: 0,
      name: 0,
      nearest: 0,
      ridge: 0,
      joint: 0,
      weighted: 0,
      stage: 0,
      stable: 0,
    });
    const support = { unavailable: bucket(), none: bucket(), few: bucket(), many: bucket() };
    // Grade after freezing. An unavailable directory is different from a
    // project with no usable examples, even if neither can be learned.
    for (const r of results) {
      const ids = new Set(refs.filter((t) => t.meetingId === r.meeting).map((t) => t.scopeId));
      if (ids.size !== 1) continue;
      const [target] = ids;
      const n = r.support.get(target);
      const b =
        n === undefined ? support.unavailable : !n ? support.none : n <= 2 ? support.few : support.many;
      b.total++;
      for (const field of ['name', 'nearest', 'ridge', 'joint', 'weighted', 'stage', 'stable'] as const)
        if (r[field] === target) b[field]++;
    }
    function evaluate(name: Exclude<keyof (typeof results)[number], 'meeting' | 'sources' | 'support'>) {
      const rows = results.flatMap((r) => (r[name] ? [{ meeting: r.meeting, scope: r[name]! }] : []));
      const { score, frozen, admitted } = freezeStack(grade, [start, { name, rows }], first);
      const { gain, covered } = frozen[1];
      return {
        alone: score(admitted[1]).project,
        gain: score(gain).project,
        manual: score(new Map([...gain].filter(([id]) => manual.has(id)))).project,
        covered,
      };
    }
    return {
      ran: results.length,
      support,
      baseline: baseline.score(baseline.kept),
      name: evaluate('name'),
      nearest: evaluate('nearest'),
      ridge: evaluate('ridge'),
      joint: evaluate('joint'),
      weighted: evaluate('weighted'),
      stage: evaluate('stage'),
      few: evaluate('few'),
      agreed: evaluate('agreed'),
      stable: evaluate('stable'),
    };
  }
  return {
    total: input.docs.filter((d) => d.workspace === input.workspace).length,
    first: pass(true),
    back: pass(false),
    heldFirst: pass(true, true),
    heldBack: pass(false, true),
  };
}
