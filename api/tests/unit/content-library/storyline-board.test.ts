import { it, expect } from 'vitest';
import { buildBoard } from '../../../src/modules/content-library/views/storylineBoard.js';
import type { LineFact } from '../../../src/modules/content-library/storylines/issues.js';
const now = new Date('2026-12-16');
const raw: LineFact[] = [
  { id: 'd', kind: 'decision', text: '设备移交', at: '2026-01-02', meetingId: 'm' },
  { id: 'q', kind: 'question', text: '如何验收', at: '2026-01-01', meetingId: 'm' },
  { id: 'c', kind: 'commitment', text: '提交报告', implements: 'd', at: null },
  { id: 'r', kind: 'risk', text: '账号异常', at: null },
];
const lines = [
  { lineId: 'one', key: 'x', label: '采购', ids: ['decision:d', 'question:missing'] },
  { lineId: 'two', key: 'y', label: '跟进', ids: ['decision:d', 'question:q'] },
];
it('同一个行动可从多线引用，去重计数；未归属风险可见且不伪造时间', () => {
  const board = buildBoard(lines, raw, now);
  expect(board.items.map((x) => x.key)).toEqual(['y', 'x']);
  expect(board.items.every((i) => i.attention.some((c) => c.id === 'c'))).toBe(true);
  expect(board.unassigned).toEqual([raw[3]]);
  expect(board.totals).toMatchObject({ sources: 4, assigned: 3, actions: 1 });
  expect(JSON.stringify(board)).not.toContain('missing');
});
it('移除授权来源后不泄露标题或数量，版本和顺序可复现', () => {
  const first = buildBoard(lines, raw, now);
  expect(buildBoard([...lines].reverse(), [...raw].reverse(), now)).toEqual(first);
  const limited = buildBoard(lines, [raw[1]], now);
  expect(limited.items.map((i) => i.lineId)).toEqual(['two']);
  expect(limited.version).not.toBe(first.version);
  expect(limited.totals.sources).toBe(1);
});
