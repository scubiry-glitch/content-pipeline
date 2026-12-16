import { it, expect } from 'vitest';
import { learnOrder } from '../../../scripts/knowledge/meeting-ranking.js';
const sample = (id: string, when: string) => ({
  id,
  when,
  workspace: 'w',
  family: id,
  print: id,
  signals: [
    { scope: 'p', features: [1, 0] },
    { scope: 's', features: [0, 1] },
  ],
  fallback: ['p'],
});
const earlier = sample('first', '01'),
  query = sample('later', '05');
const r = { meetingId: 'first', scopeId: 's', boundAt: '03', kind: 'client', confirmed: true };
function run(source = earlier, row = r, held = ['later'], denied: string[] = []) {
  return learnOrder('w', 'client', [query, source], [row], new Set(held), new Set(denied)).get(query.id);
}
it('learns signal preference from feedback rather than copying earlier IDs', () => {
  const target = {
    ...query,
    signals: [
      { scope: 'another', features: [0, 1] },
      { scope: 'other', features: [1, 0] },
    ],
  };
  const y = learnOrder('w', 'client', [earlier, target], [r], new Set(['later']), new Set());
  expect(y.get(query.id)).toMatchObject({ pick: ['another'], families: 1 });
  expect(y.get(earlier.id)?.families).toBe(0);
});
it('isolates same-family copies, unavailable labels and excluded relationships', () => {
  for (const x of [
    run({ ...earlier, workspace: 'f' }),
    run({ ...earlier, when: '05' }),
    run({ ...earlier, family: 'later' }),
    run({ ...earlier, print: 'later' }),
    run(earlier, { ...r, boundAt: '05' }),
    run(earlier, { ...r, kind: 'project' }),
    run(earlier, r, ['first']),
    run(earlier, r, [], ['first:s']),
  ])
    expect(x).toMatchObject({ pick: ['p'], families: 0 });
  expect(run(earlier, r, [], ['later:s'])?.pick).toEqual(['p']);
});
it('does not use automatic bindings or treat disputed copies as competing labels', () => {
  const copy = { ...sample('copy', '02'), family: 'first' };
  const check = (refs: (typeof r)[]) =>
    learnOrder('w', 'client', [earlier, copy, query], refs, new Set(), new Set()).get('later');
  expect(check([r, { ...r, meetingId: 'copy', scopeId: 'p' }])?.families).toBe(0);
  expect(check([r, { ...r, meetingId: 'copy' }])?.families).toBe(1);
  expect(check([{ ...r, automatic: true } as typeof r])?.families).toBe(0);
});
