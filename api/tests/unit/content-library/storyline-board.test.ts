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

it('未归线决策按实际履约关系汇集行动，线索单列，计数不变', () => {
  const d = { ...raw[0], agendaId: 'a', anchors: [4] };
  const task = { ...raw[2], text: '提交设备清单', implements: undefined, meetingId: 'm', agendaId: 'a' };
  const board = buildBoard(
    [],
    [d, raw[2], { ...task, id: 's' }, { ...task, id: 't', agendaId: undefined, anchors: [4] }],
    now,
  );
  expect(board.followUps).toEqual([
    {
      decisionId: 'd',
      actions: [
        { id: 'c', basis: 'implements' },
        { id: 's', basis: 'agenda' },
        { id: 't', basis: 'turn' },
      ],
    },
  ]);
  expect(board.totals).toEqual({ assigned: 0, sources: 4, actions: 3 });
  expect(board.unassigned).toHaveLength(4);
  expect(JSON.stringify(board)).not.toMatch(/agendaId|blockedLink/);
});
it('歧义、跨会、排除、已失效或不可见的目标不作建议', () => {
  const task = {
    ...raw[2],
    text: '提交设备清单',
    implements: undefined,
    meetingId: 'm',
    agendaId: 'a',
    anchors: [4],
  };
  const d = { ...raw[0], agendaId: 'a', anchors: [4] };
  for (const entries of [
    [d, { ...d, id: 'd2' }],
    [{ ...d, state: 'superseded' }],
    [{ ...d, meetingId: 'other' }],
    [],
  ]) {
    expect(buildBoard([], [...entries, task], now).followUps).toEqual([]);
  }
  expect(buildBoard(lines, [d, { ...d, id: 'd2' }, task], now).followUps).toEqual([]);
  expect(buildBoard([], [d, { ...task, blockedLink: true }], now).followUps).toEqual([]);
});

it('只共享议程或原文位置，没有业务词印证时不建议', () => {
  const d = { ...raw[0], agendaId: 'a', anchors: [4] };
  const task = { ...raw[2], implements: undefined, meetingId: 'm', agendaId: 'a', anchors: [4] };
  expect(buildBoard([], [d, task], now).followUps).toEqual([]);
});
