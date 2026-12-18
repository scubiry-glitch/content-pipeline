import { expect, it, vi } from 'vitest';
import {
  extractFacts,
  verifyJudgment,
  judgeFacts,
  compareRelations,
} from '../../../src/modules/meeting-notes/memory/relationJudgment.js';
import { judgeSelections, splitEvidence } from '../../../src/modules/meeting-notes/memory/selectedFacts.js';
import { checkSelections } from '../../../src/modules/meeting-notes/memory/selectedFacts.js';
import { matchInput } from '../../../src/modules/meeting-notes/memory/selectedFacts.js';

const task = '给展馆送两份图纸，签字验收才算交付。';
const first = '图纸已送到展馆，尚未签收';
const other = '另订一批样纸';
const text = [first + '。' + other + '。'];
const options = [
  { source: task, project: null, detail: '此前签字人请假' },
  { source: '请把样纸给工厂。', project: null, detail: '' },
];
const facts = [
  { line: 1, quote: first },
  { line: 1, quote: other },
];
const answer = {
  fact: 1,
  target: 1,
  identity: 'same',
  change: 'progresses',
  origin: '给展馆送两份图纸',
  counter: '尚未签收',
};
it('先读本场，不提供历史答案。同轮两件事独立核对，背景不可充当原话', async () => {
  const ask = vi
    .fn()
    .mockResolvedValueOnce({ facts })
    .mockResolvedValueOnce({
      judgments: [
        answer,
        { fact: 2, target: null, identity: 'branch', change: 'uncertain', origin: '', counter: '' },
      ],
    });
  const r = await judgeFacts(text, options, ask);
  expect(ask.mock.calls[0][1]).toEqual({ current: text });
  expect(ask.mock.calls[1][1]).toEqual({ facts, options });
  expect(r?.map((x) => x.identity)).toEqual(['same', 'branch']);
  expect(r?.[0].current).toBe(first);
  expect(verifyJudgment(facts, options, { ...answer, origin: '此前签字人请假' })).toBeNull();
});
it('拒绝重叠、错轮、重复出现和伪造片段', () => {
  for (const xs of [
    [facts[0], facts[0]],
    [facts[0], { line: 1, quote: '尚未签收' }],
    [{ line: 2, quote: first }],
    [{ line: 1, quote: '错误内容' }],
  ])
    expect(extractFacts(text, { facts: xs })).toBeNull();
  expect(extractFacts([first + first], { facts: [facts[0]] })).toBeNull();
});
it('反证、身份、交付和唯一来源均须成立', () => {
  for (const patch of [
    { target: 3 },
    { fact: 0 },
    { change: 'completes' },
    { identity: 'branch' },
    { target: null },
    { counter: '另一条证据' },
    { origin: '图纸' },
  ])
    expect(verifyJudgment(facts, options, { ...answer, ...patch })).toBeNull();
  expect(verifyJudgment(facts, [options[0], options[0]], answer)).toBeNull();
});
it('拒答不算负例，漏判、重复判断与同一交付互相矛盾均不建议绑定', async () => {
  const ask = vi.fn().mockResolvedValueOnce({ facts: [] });
  expect(await judgeFacts(text, options, ask)).toEqual([]);
  expect(ask).toHaveBeenCalledTimes(1);
  for (const judgments of [
    [answer],
    [answer, answer],
    [answer, { ...answer, fact: 2, change: 'cancels', counter: '' }],
  ]) {
    const f = vi.fn().mockResolvedValueOnce({ facts }).mockResolvedValueOnce({ judgments });
    expect(await judgeFacts(text, options, f)).toBeNull();
  }
});
it('相同候选对照只给片段和看全文，候选缺席留在正例分母', async () => {
  const ask = vi
    .fn()
    .mockResolvedValueOnce({
      target: 1,
      current: first,
      change: 'progresses',
      scope: null,
      origin: answer.origin,
      next: '',
    })
    .mockResolvedValueOnce({ facts: [facts[0]] })
    .mockResolvedValueOnce({ judgments: [answer] })
    .mockResolvedValueOnce({ facts: [] });
  const r = await compareRelations([first], text, options, ask);
  expect(r.given?.[0].target).toBe(1);
  expect(r.direct?.[0].target).toBe(1);
  expect(r.full).toEqual([]);
  expect(ask.mock.calls[3][1]).toEqual({ current: text });
});
it('只提供编号供选择，程序从同一轮取回两项独立原文，部分交付不得结项', async () => {
  const spans = splitEvidence(text);
  expect(spans.map((x) => x.line)).toEqual([1, 1]);
  const pick = { fact: 1, target: 1, change: 'progresses', limit: 'partial' };
  const topic = { fact: 2, target: null, change: 'topic', limit: 'none' };
  const ask = vi
    .fn()
    .mockResolvedValueOnce({ facts: [1, 2] })
    .mockResolvedValueOnce({ judgments: [pick, topic] });
  const got = await judgeSelections(text, options, ask);
  expect(got?.[0]).toMatchObject({ origin: task, current: first + '。', identity: 'same' });
  expect(got?.[1]).toMatchObject({ identity: 'topic', target: null });
  expect(JSON.stringify(ask.mock.calls[0])).not.toContain(task);
  for (const patch of [
    { change: 'completes' },
    { target: 4 },
    { target: null },
    { change: 'branch' },
    { limit: 'conflict' },
  ]) {
    const f = vi
      .fn()
      .mockResolvedValueOnce({ facts: [1] })
      .mockResolvedValueOnce({ judgments: [{ ...pick, ...patch }] });
    expect(await judgeSelections(text, options, f)).toBeNull();
  }
});
it('不接受冒用其他事实的编号、重复编号、无来源和不确定的完成', async () => {
  for (const facts of [[0], [3], [1, 1]]) {
    const f = vi.fn().mockResolvedValueOnce({ facts });
    expect(await judgeSelections(text, options, f)).toBeNull();
    expect(f).toHaveBeenCalledTimes(1);
  }
  const f = vi
    .fn()
    .mockResolvedValueOnce({ facts: [1] })
    .mockResolvedValueOnce({ judgments: [{ fact: 1, target: 2, change: 'completes', limit: 'none' }] });
  expect(await judgeSelections(text, [options[0], options[0]], f)).toBeNull();
});
it('允许模型按十进制字符串返回编号，拒绝布尔值、空白、浮点和指数', () => {
  const choose = (target: unknown) =>
    checkSelections(splitEvidence([first]), options, {
      judgments: [{ fact: 1, target, change: 'progresses', limit: 'partial' }],
    });
  expect(choose('1')?.[0].target).toBe(1);
  for (const t of [true, '1.0', '1e0', ' 1', '01', '+1']) expect(choose(t)).toBeNull();
});
it('判断任务身份时隐藏项目答案，只有本题候选序号可选', () => {
  expect(matchInput(splitEvidence(text), [{ ...options[0], project: 'S9' }]).options).toEqual([
    { id: 1, source: task, detail: options[0].detail },
  ]);
});
