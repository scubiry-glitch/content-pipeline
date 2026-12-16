import { maskedSubjects, type MaskInput } from '../../src/modules/meeting-notes/scope/maskedSubjects.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

export async function maskedStudy(
  input: MaskInput & { refs: Parameters<typeof freezeStack>[0]['refs'] },
  base: Record<'first' | 'back', Proposal[]>,
  encode: Parameters<typeof maskedSubjects>[1],
) {
  const predictions = await maskedSubjects(
    { ...input, feedback: input.refs.map((r) => ({ ...r, workspace: input.workspace })) },
    encode,
  );
  function evaluate(which: 'first' | 'back') {
    const rows = predictions[which];
    const grade = (attempts: Proposal[]) => {
      const f = freezeStack(
        { ...input, roots: new Set<string>() },
        [
          { name: 'base', rows: base[which] },
          { name: 'test', rows: attempts },
        ],
        which === 'first',
      );
      const g = f.score(f.frozen[1].gain);
      return {
        n: attempts.length,
        total: f.kept.size,
        gain: { covered: g.covered, project: g.project, client: g.client },
      };
    };
    const score = (keep: (x: (typeof rows)[number]) => boolean) =>
      grade(rows.filter(keep).map((x) => x.literal));
    const matches = predictions.matches[which];
    const aligned = (m: (typeof matches)[number]) =>
      rows.some(
        (r) => r.meeting === m.meeting && r.recovered && 'scope' in r.literal && r.literal.scope === m.scope,
      );
    return {
      contests: rows.filter((r) => r.alternatives >= 2).length,
      expected: Math.round(rows.reduce((a, b) => a + b.chance, 0) * 10) / 10,
      literal: score(() => true),
      repeated: score((x) => x.mentions >= 2),
      recovered: score((x) => x.recovered),
      confirmed: score((x) => x.confirmed),
      stage: score((x) => x.recovered && x.stage),
      repeatedConfirmed: score((x) => x.confirmed && x.mentions >= 2),
      prior: grade(predictions.prior[which]),
      matched: grade(matches),
      beyondPrior: grade(
        matches.filter(
          (m) => !predictions.prior[which].some((p) => p.meeting === m.meeting && p.scope === m.scope),
        ),
      ),
      samePrior: grade(
        matches.filter((m) =>
          predictions.prior[which].some((p) => p.meeting === m.meeting && p.scope === m.scope),
        ),
      ),
      contrasted: grade(matches.filter((m) => m.contrast)),
      two: grade(matches.filter((m) => m.two)),
      manual: grade(matches.filter((m) => m.manual)),
      agreement: grade(matches.filter(aligned)),
      contrastedAgreement: grade(matches.filter((m) => m.contrast && aligned(m))),
    };
  }
  return {
    total: input.docs.filter((d) => d.workspace === input.workspace).length,
    first: evaluate('first'),
    back: evaluate('back'),
  };
}
