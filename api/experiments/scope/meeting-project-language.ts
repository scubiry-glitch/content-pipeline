import {
  projectLanguage,
  type LanguageInput,
} from '../../src/modules/meeting-notes/scope/projectLanguage.js';
import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';

export function languageStudy(input: LanguageInput, base: Record<'first' | 'back', Proposal[]>) {
  const predict = projectLanguage(input);
  const grade = { ...input, roots: new Set<string>() };
  const manual = new Set(
    input.refs.filter((r) => r.kind === 'project' && r.confirmed).map((r) => r.meetingId),
  );
  type Mode = Parameters<typeof predict>[0];
  const results = new Map<Mode, Map<string, 'hit' | 'conflict' | 'unknown'>>();
  const pass = (mode: Mode, holdout?: 'hour') => {
    const choices = predict(mode, holdout);
    const baseline = { name: 'baseline', rows: base[mode === 'back' ? 'back' : 'first'] };
    const first = mode !== 'back';
    const initial = freezeStack(grade, [baseline], first);
    function evaluate(name: Exclude<keyof (typeof choices)[number], 'meeting' | 'shared'>) {
      const rows = choices.flatMap((r) => (r[name] ? [{ meeting: r.meeting, scope: r[name]! }] : []));
      // The directory arm is the only first-arrival diagnostic with late scopes.
      // Use previously gated baseline meetings even for that arm.
      const { frozen, score } = freezeStack(
        grade,
        [
          { ...baseline, rows: baseline.rows.filter((t) => initial.kept.has(t.meeting)) },
          { name, rows },
        ],
        mode !== 'directory' && first,
      );
      const { gain, overlap, disagree, covered } = frozen[1];
      if (!holdout && name === 'body') {
        const states = new Map<string, 'hit' | 'conflict' | 'unknown'>();
        for (const [id, picks] of gain) {
          const gradeOne = score(new Map([[id, picks]])).project;
          states.set(id, gradeOne.hit ? 'hit' : gradeOne.conflict ? 'conflict' : 'unknown');
        }
        results.set(mode, states);
      }
      return {
        gain: score(gain).project,
        manual: score(new Map([...gain].filter(([id]) => manual.has(id)))).project,
        covered,
        overlap,
        disagree,
      };
    }
    return {
      ran: choices.length,
      shared: choices.filter((r) => r.shared).length,
      baseline: initial.score(initial.kept),
      body: evaluate('body'),
      repeated: evaluate('repeated'),
      action: evaluate('action'),
      rest: evaluate('rest'),
      paired: evaluate('paired'),
      within: evaluate('within'),
      consistent: evaluate('consistent'),
      ...(holdout
        ? { panel: evaluate('panel'), panelStage: evaluate('panelStage'), panelOrg: evaluate('panelOrg') }
        : {}),
    };
  };
  const first = pass('first'),
    day = pass('day'),
    week = pass('week'),
    weekRecorded = pass('weekRecorded'),
    weekUnrecorded = pass('weekUnrecorded'),
    feedback = pass('feedback'),
    directory = pass('directory'),
    back = pass('back');
  function changes(from: Mode, to: Mode) {
    const a = results.get(from)!,
      b = results.get(to)!;
    const diff = { found: 0, corrected: 0, broken: 0, lost: 0, addedConflict: 0, avoidedConflict: 0 };
    for (const id of new Set([...a.keys(), ...b.keys()])) {
      const x = a.get(id),
        y = b.get(id);
      if (!x && y === 'hit') diff.found++;
      if (x === 'conflict' && y === 'hit') diff.corrected++;
      if (x === 'hit' && y === 'conflict') diff.broken++;
      if (x === 'hit' && !y) diff.lost++;
      if (!x && y === 'conflict') diff.addedConflict++;
      if (x === 'conflict' && !y) diff.avoidedConflict++;
    }
    return diff;
  }
  return {
    total: input.docs.filter((d) => d.workspace === input.workspace).length,
    first,
    day,
    week,
    weekRecorded,
    weekUnrecorded,
    feedback,
    directory,
    back,
    held: {
      first: pass('first', 'hour'),
      week: pass('week', 'hour'),
      feedback: pass('feedback', 'hour'),
      back: pass('back', 'hour'),
    },
    changes: {
      day: changes('first', 'day'),
      week: changes('first', 'week'),
      weekRecorded: changes('first', 'weekRecorded'),
      weekUnrecorded: changes('first', 'weekUnrecorded'),
      feedback: changes('first', 'feedback'),
      directory: changes('feedback', 'directory'),
    },
  };
}
