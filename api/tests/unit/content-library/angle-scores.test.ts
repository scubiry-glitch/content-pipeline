import { expect, it } from 'vitest';
import type { Angle } from '../../../src/modules/content-library/storylines/angles.js';
import { scoreAngle } from '../../../src/modules/content-library/storylines/angleScores.js';
const match = (day: number, session = day, kind = 'decision') => ({
  from: 'f' + day,
  key: 'k' + day,
  label: 't',
  at: '2026-01-' + String(day).padStart(2, '0'),
  session,
  factKind: kind,
  citation: { meetingId: 'm' + day, turn: day },
});
const angle: Angle = {
  kind: 'business',
  id: 'a',
  version: 'v',
  count: 3,
  meetings: 3,
  title: '交付',
  recommended: true,
  matches: [match(28), match(15), match(14)],
};
const score = (matches: Angle['matches']) => scoreAngle({ ...angle, matches }, [], Date.parse('2026-01-28'))!;
it('等长窗口比较去重的决定和承诺，同场多次引用及讨论不计加速', () => {
  const normal = score(angle.matches);
  expect(normal).toMatchObject({ current: 2, previous: 1, acceleration: 20, contrast: null });
  expect(score([...angle.matches, match(21, 28), match(22, 22, 'question')]).acceleration).toBe(20);
  expect(score([match(28), match(3), match(14)]).acceleration).toBe(-20);
  expect(score([match(21), match(28)]).acceleration).toBeNull();
  expect(score([match(28), match(1)]).acceleration).toBe(0);
  expect(score([...angle.matches, match(28)])).toEqual(normal);
});
it('有据可查的替代比分歧信号更强，弱线索和无关的边不能得分', () => {
  const e = {
    rel: 'contested_by',
    from: 'f28',
    to: 't',
    meetingId: 'm28',
    at: '2026-01-28',
    status: 'active' as const,
    cross: false,
    turn: 2,
  };
  const swap = { ...e, rel: 'supersedes', cross: true };
  const read = (edge: typeof e) => scoreAngle(angle, [edge], Date.parse('2026-01-28'))!;
  expect(read(e).contrast).toBeLessThan(read(swap).contrast!);
  expect(read(swap).basis?.turn).toBe(2);
  for (const change of [
    { from: 'x' },
    { turn: 0 },
    { meetingId: 'other' },
    { status: 'proposed' as const },
    { rel: 'based_on' },
  ]) {
    expect(scoreAngle(angle, [{ ...swap, ...change }], Date.parse('2026-01-28'))?.contrast).toBeNull();
  }
  expect(scoreAngle({ ...angle, kind: 'subject' }, [], 0)).toBeUndefined();
});

import { applyReview, prepareReview } from '../../../src/modules/content-library/storylines/angleReview.js';
it('模型反差要有按日期先后出现的两项可核对节选，语义仍待人核验', () => {
  const rows = angle.matches.map((m, i) => ({
    ...m,
    text: ['试点取消人工审核', '试点小组调整人员', '试点要求逐笔人工审核'][i],
  }));
  const prepared = prepareReview('ws', null, [{ ...angle, matches: rows }])!;
  const contrast = { before: 3, after: 1, expectation: '逐笔人工审核', result: '取消人工审核' };
  const read = (c: object) =>
    applyReview(
      prepared,
      JSON.stringify({
        picks: [
          { candidate: 1, title: '试点审核', question: '试点如何审核？', keep: [1, 2, 3], contrast: c },
        ],
      }),
    )[0];
  expect(scoreAngle(read(contrast), [], 0)).toMatchObject({
    contrast: 80,
    prior: rows[2].citation,
    basis: rows[0].citation,
  });
  for (const bad of [
    { result: '毫无根据的结论' },
    { before: 1 },
    { before: 8 },
    { before: 1, after: 3, expectation: contrast.result, result: contrast.expectation },
  ]) {
    expect(read({ ...contrast, ...bad }).contrastPair).toBeUndefined();
  }
  rows[0].factKind = 'commitment';
  expect(read(contrast).contrastPair).toBeUndefined();
});
