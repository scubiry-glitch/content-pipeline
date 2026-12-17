import { conditionalRanks, type Sample } from '../../src/modules/meeting-notes/scope/conditionalRanking.js';
import { prepareIntake } from '../../src/modules/meeting-notes/scope/intakeRetrieval.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

export async function rankingStudy(
  input: Sample,
  base: Record<'first' | 'back', Proposal[]>,
  encode: Parameters<typeof prepareIntake>[1],
) {
  const index = await prepareIntake(input, encode);
  const grade = { ...input, roots: new Set<string>() };
  async function pass(first: boolean) {
    const rows = await conditionalRanks(input, index, first, encode);
    const { refs } = freezeStack(grade, [], first);
    const cold = { known: 0, hit: 0, conflict: 0, unavailable: 0, impossibleChoice: 0 };
    const selected = new Set(rows.map((r) => r.meeting));
    const missing = index.rows.filter(
      (d) =>
        !selected.has(d.id) &&
        new Set(refs.filter((r) => r.meetingId === d.id && r.kind === 'project').map((r) => r.scopeId))
          .size === 1,
    ).length;
    for (const row of rows) {
      const targets = [
        ...new Set(
          refs.filter((r) => r.meetingId === row.meeting && r.kind === 'project').map((r) => r.scopeId),
        ),
      ];
      if (targets.length !== 1 || row.project.history.includes(targets[0])) continue;
      cold.known++;
      const target = input.catalog.find((s) => s.workspace === input.workspace && s.id === targets[0]);
      const when = index.rows.find((d) => d.id === row.meeting)?.when;
      if (first && !(when && target?.createdAt && target.createdAt < when)) {
        cold.unavailable++;
        if (row.project.name) cold.impossibleChoice++;
      }
      if (row.project.name) cold[row.project.name === targets[0] ? 'hit' : 'conflict']++;
    }
    const score = (k: Exclude<keyof (typeof rows)[number]['project'], 'history' | 'exceedances'>) => {
      const picks = rows.flatMap((r) =>
        [r.project[k], r.client[k]].flatMap((scope) => (scope ? [{ meeting: r.meeting, scope }] : [])),
      );
      const frozen = freezeStack(
        grade,
        [
          { name: 'base', rows: base[first ? 'first' : 'back'] },
          { name: k, rows: picks },
        ],
        first,
      );
      return {
        alone: frozen.score(frozen.admitted[1]),
        gain: frozen.score(frozen.frozen[1].gain),
        total: frozen.score(frozen.kept),
      };
    };
    return {
      eligible: rows.length,
      missing,
      cold,
      body: score('body'),
      work: score('work'),
      name: score('name'),
      ranked: score('ranked'),
      tested: score('tested'),
      matched: score('matched'),
      agree: score('agree'),
      shuffled: score('shuffled'),
    };
  }
  return { total: index.rows.length, first: await pass(true), back: await pass(false) };
}
