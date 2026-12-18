import { it, expect } from 'vitest';
import {
  blindCase,
  pairedReview,
  scoreRelations,
} from '../../../src/modules/meeting-notes/memory/relationStudy.js';
import { relationExamples } from '../../fixtures/relationJudgment.js';
import { stablePairs } from '../../../src/modules/meeting-notes/memory/relationStudy.js';

const s = blindCase({
  current: ['样品已寄出，对方尚未验收。另一件事已经结束。'],
  options: [{ source: '寄出样品，以验收为准。', detail: '', project: null }],
});
const l = {
  key: s.key,
  rows: [{ line: 1, current: '样品已寄出', origin: '寄出样品', target: 1, change: 'progresses' }],
};
const ok = { ...l.rows[0], fact: 1, identity: 'same' as const, change: 'progresses' as const, counter: '' };
it('两份标注同时核对位置、任务与判断，错位、缺席及重复各自处理', () => {
  const a = pairedReview([s], [l], [l]);
  expect(a.agreed.size).toBe(1);
  expect(pairedReview([s], [l], []).missing).toBe(1);
  expect(
    pairedReview([s], [l], [{ ...l, rows: [{ ...l.rows[0], current: '另一件事已经结束' }] }]).disputed,
  ).toBe(1);
  expect(() => pairedReview([s], [l, l], [l])).toThrow();
  expect(() => pairedReview([{ ...s, current: ['改了原话'] }], [l], [l])).toThrow();
  expect(() => pairedReview([s], [{ ...l, rows: [{ ...l.rows[0], current: '没有这句话' }] }], [l])).toThrow();
});
it('同一轮选错片段算误接。多次选择同一项不能重复得分。未标注不能充当负例', () => {
  const refs = pairedReview([s], [l], [l]).agreed;
  const grade = (rows: any) => scoreRelations([s], refs, new Map([[s.key, rows]]));
  expect(grade([{ ...ok, current: '另一件事已经结束', change: 'completes' }])).toMatchObject({
    paired: 0,
    selected: 1,
    falseComplete: 1,
  });
  expect(grade([ok, { ...ok, current: '另一件事已经结束', fact: 2 }])).toMatchObject({
    paired: 1,
    selected: 2,
    exact: 1,
    precision: 0.5,
  });
  expect(grade(null)).toMatchObject({ invalid: 1, positive: 1, recall: 0 });
  expect(scoreRelations([s], new Map(), new Map([[s.key, [ok]]]))).toMatchObject({
    unlabelled: 1,
    precision: null,
    falseCompleteRate: null,
  });
});
it('正确任务不在候选和明确无关分开，伪造引用无效', () => {
  const labs = { ...l, rows: [{ ...l.rows[0], outside: true, origin: '', target: null }] };
  expect(scoreRelations([s], pairedReview([s], [labs], [labs]).agreed, new Map([[s.key, []]]))).toMatchObject(
    { positive: 1, outside: 1, recall: 0 },
  );
  expect(scoreRelations([s], new Map(), new Map([[s.key, [{ ...ok, origin: '编造引文' }]]]))).toMatchObject({
    invalid: 1,
  });
});
it('构造样本固定十项判断，全文仅改变位置，包含同轮多事、缺席和无关', () => {
  for (const full of [false, true]) {
    const all = relationExamples(full),
      sheets = all.map((x) => x.sheet),
      refs = all.map((x) => x.ref);
    const review = pairedReview(sheets, refs, refs);
    expect(review.agreed.size).toBe(8);
    const stats = scoreRelations(sheets, review.agreed, new Map());
    expect(stats).toMatchObject({ positive: 9, detached: 1, outside: 1 });
  }
});
it('倒序对照按原任务与原文对齐，位置偏差、状态分歧和拒答单列', () => {
  const cases = [ok, { ...ok, line: 2, current: '样品没有发出。', fact: 2 }];
  const reversed = cases.map((x) => ({ ...x, target: 2 }));
  expect(stablePairs(2, cases, reversed)?.length).toBe(2);
  expect(stablePairs(2, cases, cases)).toEqual([]);
  expect(stablePairs(2, cases, [{ ...reversed[0], change: 'completes' }])).toEqual([]);
  expect(stablePairs(2, cases, null)).toBeNull();
});
it('离线评分拒绝自相矛盾的同任务结果和与身份不符的标签', () => {
  for (const invalid of [
    [ok, { ...ok, current: '另一件事已经结束', fact: 2, change: 'cancels' }],
    [{ ...ok, target: null, identity: 'topic', change: 'unrelated', origin: '' }],
    [{ ...ok, limit: 'partial', change: 'continues' }],
  ]) {
    expect(scoreRelations([s], new Map(), new Map([[s.key, invalid as any]]))).toMatchObject({ invalid: 1 });
  }
});
