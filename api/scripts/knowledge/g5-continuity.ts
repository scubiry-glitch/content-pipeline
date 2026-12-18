// Frozen, fictional second domain. No expected assignment enters either resolver.
import { remember, type Entry } from './g5-memory.js';
type Input = { id: string; reference?: Entry['reference'] };
const first: Input = { id: 'old', reference: ['运营商甲', '采购单17', '车站广播', '南段'] };
const controls: Input[] = [
  first,
  { id: 'old' },
  { id: 'updated', reference: first.reference },
  { id: 'renewed', reference: first.reference },
  { id: 'second', reference: ['运营商甲', '采购单17', '车站广播', '北段'] },
  { id: 'third', reference: ['运营商甲', '采购单17', '车站标牌', '南段'] },
  { id: 'fourth', reference: ['运营商甲', '采购单18', '车站广播', '南段'] },
  { id: 'fifth', reference: ['运营商乙', '采购单17', '车站广播', '南段'] },
  { id: 'sixth', reference: ['运营商乙', '采购单18', '车站广播', '北段'] },
  { id: 'seventh', reference: ['运营商甲', '采购单17', '车站广播', '加开'] },
  { id: 'anonymous' },
  { id: 'incomplete', reference: ['运营商甲', '采购单17', '车站广播', ''] },
];
// For a given pair, can a link saved before the update find the correct visible
// successor? Abstaining on a new document is safe. Missing links on true continuations count as misses.
type Memory = ReturnType<typeof remember>[number];
export function canContinue(old: Memory, cur: Memory) {
  if (old.conflict || cur.conflict) return false;
  if (old.project && cur.project && old.project !== cur.project) return false;
  if (old.reference && cur.reference) return old.reference === cur.reference;
  return old.anchor === cur.anchor;
}
export function continuity(reverse = false) {
  const score = () => ({ correct: 0, falseJoins: 0, misses: 0 });
  const result = { total: controls.length, withoutProof: 0, ledger: score(), B: score(), C: score() };
  const cases = controls.map((input, i) => ({ input, i }));
  for (const { input, i } of reverse ? cases.reverse() : cases) {
    const index = new Map<string, string>();
    const snapshot = (entry: Input, known: number) =>
      remember(
        'test',
        [{ ...entry, meeting: 'intake', ws: 'test', known, kind: 'commitment' }],
        [],
        known,
        known,
        index,
      )[0];
    const old = snapshot(first, 1);
    const cur = snapshot(input, 2);
    const ledger = old.anchor === cur.anchor;
    const B = canContinue(old, cur);
    const C = !old.conflict && !cur.conflict && old.independent === cur.independent;
    // The last two scenarios have the same observations and opposite hidden answers.
    const same = i < 4 || i === 10;
    if (!ledger && !cur.reference) result.withoutProof++;
    for (const key of ['ledger', 'B', 'C'] as const) {
      const answer = { ledger, B, C }[key];
      if (answer === same) result[key].correct++;
      else if (answer) result[key].falseJoins++;
      else result[key].misses++;
    }
  }
  return result;
}
