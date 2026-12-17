import { expect, it } from 'vitest';
import { openFixture } from '../../../scripts/knowledge/meeting-open-fixture.js';
const trial = openFixture();
const truth = [
  [1, 34, 11, 81],
  [2, 24, 24, 0],
  [3, 18, 18, 0],
  [4, 42, 27, 83],
  [5, 11, 11, 0],
  [6, 55, 55, 0],
  [7, 27, 27, 0],
  [8, 62, 62, 0],
  [9, 0, 0, 0],
  [10, 0, 0, 0],
  [11, 0, 0, 0],
  [12, 0, 0, 0],
];
it('hides the questions from the writer and the key from the reader', () => {
  expect(trial.write).not.toContain('补开单据');
  expect(trial.quiz()).not.toContain('答案');
  expect(trial.quiz()).toContain('补开单据');
  expect(trial.quiz()).not.toContain('候选');
  expect(trial.score([...truth].reverse())).toEqual({
    origin: 8,
    owner: 8,
    proved: 8,
    conflict: 0,
    abstain: 0,
    falseLink: 0,
  });
});
it('counts the old owner and an uncited handoff separately', () => {
  const rows = structuredClone(truth);
  rows[0][1] = 11;
  rows[3][3] = 0;
  rows[8][2] = 42;
  expect(trial.score(rows)).toMatchObject({ owner: 7, proved: 6, conflict: 1, falseLink: 1 });
});
it.each(['repeat', 'outside', 'missing', 'type'])('rejects %s result', (mode) => {
  const rows = structuredClone(truth);
  if (mode === 'repeat') rows[0][0] = 2;
  if (mode === 'outside') rows[0][2] = 567;
  if (mode === 'missing') rows.pop();
  if (mode === 'type') rows[0][1] = 81;
  expect(() => trial.score(rows)).toThrow();
});
it('cannot append invented events or external prose to working memory', () => {
  expect(() => trial.quiz([[81, 11, 34, 'unverified']])).toThrow();
  expect(() =>
    trial.quiz([
      [81, 11, 34],
      [82, 18, 24],
      [83, 27, 42],
      [84, 62, 62],
      [85, 55, 55],
      [86, 42, 999],
    ]),
  ).toThrow();
});

it('changes only the two scoped handoffs and requires their cited record on the newly transferred part', () => {
  const swapped = openFixture(false, true);
  expect(swapped.write).not.toEqual(trial.write);
  expect(swapped.score(truth)).toMatchObject({ owner: 4, conflict: 4, proved: 4 });
  const revised = structuredClone(truth);
  revised[0] = [1, 11, 11, 0];
  revised[3] = [4, 27, 27, 0];
  revised[4] = [5, 34, 11, 81];
  revised[6] = [7, 42, 27, 83];
  expect(swapped.score(revised)).toMatchObject({ owner: 8, conflict: 0, proved: 8 });
});
