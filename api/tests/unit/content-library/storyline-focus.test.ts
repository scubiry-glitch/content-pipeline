import { it, expect } from 'vitest';
import { focusThreads } from '../../../src/modules/content-library/views/storylineFocus.js';
import type { LineFact } from '../../../src/modules/content-library/storylines/issues.js';
const fact = (id: string, meetingId: string, kind: LineFact['kind'] = 'commitment'): LineFact => ({
  kind,
  id,
  text: '测试交付 ' + id,
  meetingId,
  at: '2026-01-01',
  anchors: [1],
});
const report = {
  meetingId: 'b',
  turn: 1,
  at: '2026-02-01',
  cross: true,
  rel: 'completes',
  status: 'active' as const,
  to: 'commitment:n',
};
it('线外纯汇报只接到有正式依据的一笔。待定、无原话、同场副本、人工排除都不算进展', () => {
  const source = [fact('n', 'a'), fact('s', 'a')];
  const result = focusThreads([], source, [report, report]);
  expect(result.items).toMatchObject([
    { meetings: 2, basis: 'relation', events: [{ rel: 'completes' }], facts: [{ id: 'n' }] },
  ]);
  expect(focusThreads([], source, [{ ...report, status: 'proposed' }]).items).toEqual([]);
  expect(focusThreads([], source, [{ ...report, turn: undefined }]).items).toEqual([]);
  expect(focusThreads([], source, [report], new Map([['b', 'a']])).items).toEqual([]);
  expect(focusThreads([], source, [report], new Map(), new Set(['commitment:n'])).items).toEqual([]);
});
it('同名不同交付保持独立，三场有决定的主线优先，两场只有背景的线折叠，乱序稳定', () => {
  const a = {
    lineId: '1',
    label: '试车',
    facts: [fact('1', 'a', 'decision'), fact('2', 'b'), fact('3', 'c')],
  };
  const b = { lineId: '2', label: '试车', facts: [fact('4', 'd', 'assumption'), fact('5', 'e', 'judgment')] };
  const result = focusThreads([b, a], [], []);
  expect(result.items.map((x) => [x.id, x.primary])).toEqual([
    ['1', true],
    ['2', false],
  ]);
  expect(focusThreads([{ ...a, facts: [...a.facts].reverse() }, b], [], [])).toEqual(result);
  expect(focusThreads([b], [], [], new Map([['e', 'd']])).items).toEqual([]);
});
it('同一跨会进展已被主线引用不再生成独立卡片，项目归属冲突不扩散', () => {
  const facts = [fact('n', 'a'), fact('x', 'c')];
  const line = { lineId: 'northern', label: '验收', facts };
  expect(focusThreads([line], facts, [report]).items).toMatchObject([
    { id: 'northern', meetings: 3, basis: 'relation' },
  ]);
  expect(focusThreads([line], facts, [report], new Map(), new Set(['commitment:n'])).items).toEqual([]);
});
