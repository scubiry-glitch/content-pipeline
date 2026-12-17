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

it('子议题只用同线同场的决策关系，不能扩展主线或泄露其他决策', () => {
  const decision = raw[0];
  const extra: LineFact = { id: 'a', kind: 'assumption', meetingId: 'm', text: '验收条件已完备', at: null };
  const links = new Map([['assumption:a', 'd']]);
  const line = { ...lines[0], ids: ['decision:d', 'assumption:a'] };
  const board = buildBoard([line], [decision, extra], now, undefined, links);
  expect(board.items[0].issues).toHaveLength(1);
  expect(board.items[0].issues[0].facts).toHaveLength(2);
  expect(board.items[0].version).not.toBe(buildBoard([line], [decision, extra], now).items[0].version);
  expect(
    buildBoard([line], [decision, { ...extra, meetingId: 'other' }], now, undefined, links).items[0].issues,
  ).toHaveLength(2);
  const split = [lines[0], { ...lines[1], ids: ['assumption:a'] }];
  expect(buildBoard(split, [decision, extra], now, undefined, links)).toEqual(
    buildBoard(split, [decision, extra], now),
  );
});

it('子议题标题保留完整的相对账期，避免截成孤立数字', () => {
  const d = { ...raw[0], text: '讨论T+3提前结算与T+7两种方案' };
  const board = buildBoard([lines[0]], [d, raw[2]], now);
  expect(board.items[0].issues[0].label).toContain('T+3');
});

it('决策子议题引用跨改名、替代和可见范围变化，不能落到其他主线或同名决策', () => {
  const first = raw[0];
  const second = {
    ...first,
    id: 'new',
    supersedes: first.id,
    text: '更换交货地点',
    meetingId: 'm2',
    at: '2026-02-01',
  };
  const get = (facts: LineFact[], lineId = 'L') =>
    buildBoard([{ ...lines[0], lineId, ids: facts.map((f) => 'decision:' + f.id) }], facts, now).items[0]
      .issues[0];
  const old = get([first]);
  const next = get([first, second]);
  expect(get([first, { ...first, id: 'repeat', at: '2026-05-02' }]).issueId).toBe(old.issueId);
  expect(old.issueId).toMatch(/^issue:/);
  expect(next.issueAliases).toContain(old.issueId);
  const limited = get([{ ...second, text: '调整交接日期' }]);
  expect(limited.issueId).toBe(next.issueId);
  expect(limited.issueAliases).not.toContain(old.issueId);
  expect(get([{ ...first, text: '新的方案' }]).issueId).toBe(old.issueId);
  expect(get([{ ...first, id: 'another' }]).issueId).not.toBe(old.issueId);
  expect(get([first], 'other').issueId).not.toBe(old.issueId);
  expect(get([second, first])).toEqual(next);
});
