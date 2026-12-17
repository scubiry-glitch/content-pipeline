import { randomHit } from '../../../scripts/knowledge/meeting-business-links.js';
import { expect, it } from 'vitest';
import { passageIndex, corroborateLinks } from '../../../src/modules/meeting-notes/scope/businessPassages.js';

const receipt = '陶瓷滤芯批次验收';
const report = '矩阵手册排版定稿';
const spare = '仓储备件现场交接';
const base = [
  ['q', receipt + '。' + report + '。' + spare + '。'],
  ['a', receipt + '。'],
  ['b', receipt + '。其他部门例会。'],
  ['c', report + '。'],
  ['d', spare + '。详细的办理安排。'],
];
const indexed = (xs = base) => passageIndex(xs.map(([id, text]) => ({ id, text })));
const order = ['a', 'b', 'c', 'd'];
it('uses an anchored work item to find a passage beyond the generic nearest meeting', () => {
  const r = indexed()('q', order, ['a', 'b', 'd'], report);
  expect(r.work[0]).toBe('c');
  expect(r.mixed).toContain('a');
  expect(r.mixed).toContain('c');
  expect(r.mixed).toHaveLength(3);
  expect(new Set(r.mixed).size).toBe(3);
});
it('covers distinct matters instead of spending the whole budget on the same quote', () => {
  const r = indexed()('q', order, [], report);
  expect(r.diverse.sort()).toEqual(['a', 'c', 'd']);
  expect(indexed([...base].reverse())('q', [...order].reverse(), [], report).diverse.sort()).toEqual(
    r.diverse,
  );
});
it('counts identical source passages once and uses only the permitted family representatives', () => {
  const extra = [
    ...base,
    ['foreign', report.repeat(100)],
    ['late', receipt],
    ['comment', '<!--' + report + '-->'],
    ['blank', '1234'],
  ];
  const r = indexed(extra)('q', [...order, 'comment', 'blank'], [], report);
  expect(r.work).toEqual(['c']);
  expect(r.diverse).toEqual(
    indexed(extra)('q', [...order, 'comment', 'blank', 'a', 'q'], [], report).diverse,
  );
  expect(indexed(extra)('q', order, [], report)).toEqual(indexed()('q', order, [], report));
  expect(indexed(extra)('q', [], order, report).mixed).toEqual([]);
});
it('refuses to break an exact tie at the boundary by arrival or identity', () => {
  const pool = ['c', '1', '2', '3'];
  const r = indexed([...base, ...pool.slice(1).map((i) => [i, report])])('q', pool, [], report);
  expect(r.work).toEqual([]);
  expect(r.diverse).toEqual([]);
  expect(r.mixed).toEqual([]);
});
it('preserves the semantic shortlist when there are no lexical or Stage matches', () => {
  const r = indexed([['q', '没有相同内容'], ...base.slice(1)])('q', order, order.slice(0, 3), '');
  expect(r.mixed).toEqual(['a', 'b', 'c']);
  expect(r.work).toEqual([]);
});
const witnesses = ['a', 'b', 'c'].map((meeting, i) => ({ meeting, day: '2026-01-0' + (i + 1), scope: 'p' }));
it('requires distinct dated corroboration, a Stage witness and no competing or excluded source', () => {
  const links = { mixed: ['a', 'b', 'c'], work: ['b'] };
  const ok = () => false;
  expect(corroborateLinks(links, witnesses, ok)).toBe('p');
  expect(corroborateLinks(links, witnesses.slice(0, 1), ok)).toBeUndefined();
  expect(
    corroborateLinks(
      links,
      witnesses.map((w) => ({ ...w, day: '2026-01-01' })),
      ok,
    ),
  ).toBeUndefined();
  expect(corroborateLinks(links, [witnesses[0], witnesses[2]], ok)).toBeUndefined();
  expect(
    corroborateLinks(links, [...witnesses.slice(0, 2), { ...witnesses[2], scope: 't' }], ok),
  ).toBeUndefined();
  expect(corroborateLinks(links, witnesses, () => true)).toBeUndefined();
});
it('keeps the last budget slot empty if the only remaining choices are tied', () => {
  const twin = [...base.slice(0, 1), ['1', receipt], ['2', report], ['3', spare], ['4', spare]];
  const r = indexed(twin)('q', ['1', '2', '3', '4'], ['1'], report + '。' + spare);
  expect(r.mixed).toEqual(['1', '2']);
});
it('measures expected matches when sampling without replacement from each available history', () => {
  expect(randomHit(0, 0)).toBe(0);
  expect(randomHit(4, 1)).toBeCloseTo(0.75);
  expect(randomHit(5, 2)).toBeCloseTo(0.9);
  expect(randomHit(2, 1)).toBe(1);
  expect(randomHit(3, 0)).toBe(0);
});
