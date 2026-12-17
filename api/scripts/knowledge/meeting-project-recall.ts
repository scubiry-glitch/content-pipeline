import { projectRecall } from '../../src/modules/meeting-notes/scope/projectRecall.js';
import type { LanguageInput } from '../../src/modules/meeting-notes/scope/projectLanguage.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

export function transcriptMentions(input: {
  workspace: string;
  docs: Pick<LanguageInput['docs'][number], 'id' | 'workspace' | 'text'>[];
}) {
  // Retrospective strata only. Current aliases and original titles never enter ranking.
  const normalize = (v: string) => v.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const transcripts = new Map(
    input.docs
      .filter((d) => d.workspace === input.workspace)
      .map((d) => [d.id, normalize(d.text.replace(/<!--[\s\S]*?(?:-->|$)/g, ' '))]),
  );
  return (id: string, s: { name: string; aliases?: string[] }) => {
    const text = transcripts.get(id)!;
    return [s.name, ...(s.aliases ?? [])].some((v) => normalize(v) && text.includes(normalize(v)));
  };
}

// Compare the same targets and candidate directory after all rankings are fixed.
export function recallStudy(input: LanguageInput, base: Record<'first' | 'back', Proposal[]>) {
  const predict = projectRecall(input);
  const mentions = transcriptMentions(input);
  const grade = { ...input, roots: new Set<string>() };
  function pass(first: boolean, held = false) {
    const choices = predict(first, held);
    const start = { name: 'baseline', rows: first ? base.first : base.back };
    const initial = freezeStack(grade, [start], first);
    const refs = initial.refs.filter((t) => t.kind === 'project');
    type Row = (typeof choices)[number];
    type Mode = 'directory' | 'body' | 'work' | 'actor' | 'consistent' | 'strong' | 'anchored';
    const check = (mode: Mode) => {
      const rows = choices.flatMap((c) => (c[mode] ? [{ meeting: c.meeting, scope: c[mode]! }] : []));
      const { admitted, score, frozen } = freezeStack(grade, [start, { name: mode, rows }], first);
      const { covered, gain } = frozen[1];
      const operator = new Map(
        [...gain].filter(([id]) => refs.some((r) => r.meetingId === id && r.confirmed)),
      );
      return {
        covered,
        alone: score(admitted[1]).project,
        gain: score(gain).project,
        operator: score(operator).project,
      };
    };
    function changes(data: Row[], from: Mode, to: Mode) {
      const result = { total: data.length, same: 0, corrected: 0, broken: 0, bothWrong: 0, ungraded: 0 };
      for (const c of data) {
        const labels = refs.filter((r) => r.meetingId === c.meeting).map((r) => r.scopeId);
        if (!labels.length || !c[from] || !c[to]) result.ungraded++;
        else if (c[from] === c[to]) result.same++;
        else if (labels.includes(c[to]!)) result.corrected++;
        else if (labels.includes(c[from]!)) result.broken++;
        else result.bothWrong++;
      }
      return result;
    }
    const available = new Set<string>();
    const unnamed = choices.filter((c) => {
      const actual = refs.filter((r) => r.meetingId === c.meeting);
      if (actual.length !== 1) return false;
      const s = initial.active.get(actual[0].scopeId)!;
      if (mentions(c.meeting, s)) return false;
      if (!first || (s.createdAt && s.createdAt < initial.docs.get(c.meeting)!.when))
        available.add(c.meeting);
      return true;
    });
    function gradeUnnamed(mode: Mode) {
      let hit = 0,
        conflict = 0,
        abstain = 0,
        unavailableConflict = 0;
      for (const c of unnamed) {
        if (!c[mode]) abstain++;
        else if (refs.some((r) => r.meetingId === c.meeting && r.scopeId === c[mode])) hit++;
        else {
          conflict++;
          if (!available.has(c.meeting)) unavailableConflict++;
        }
      }
      return { hit, conflict, abstain, unavailableConflict };
    }
    return {
      unnamed: {
        total: unnamed.length,
        available: available.size,
        shared: unnamed.filter((c) => c.shared).length,
        directory: gradeUnnamed('directory'),
        body: gradeUnnamed('body'),
        work: gradeUnnamed('work'),
        actor: gradeUnnamed('actor'),
        strong: gradeUnnamed('strong'),
        anchored: gradeUnnamed('anchored'),
      },
      baseline: initial.score(initial.kept),
      directory: check('directory'),
      body: check('body'),
      work: check('work'),
      actor: check('actor'),
      consistent: check('consistent'),
      strong: check('strong'),
      anchored: check('anchored'),
      learning: changes(choices, 'directory', 'body'),
      stage: changes(
        choices.filter((c) => c.stage),
        'body',
        'work',
      ),
      shared: changes(
        choices.filter((c) => c.shared),
        'work',
        'actor',
      ),
      all: changes(choices, 'body', 'actor'),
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
