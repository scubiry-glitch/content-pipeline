import { compareReading } from '../../../src/modules/meeting-notes/memory/compare.js';
import { describe, expect, it } from 'vitest';
import {
  consensus,
  checkedTrial,
  makeTrial,
  verifyPrediction,
  scoreTrials,
  blindSheet,
  applyLabels,
  type Material,
} from '../../../src/modules/meeting-notes/memory/understanding.js';
import {
  buildQuestion,
  sampleQuestions,
  projectReach,
} from '../../../src/modules/meeting-notes/memory/questions.js';
import type { Frame } from '../../../src/modules/meeting-notes/memory/projection.js';
import { fictionalTrials } from '../../fixtures/businessUnderstanding.js';
const input: Material = {
  current: ['松树十七号先交了两件，还有一件在改。'],
  options: [
    {
      project: 'S2',
      source: '请交付山地运输架三件。',
      raw: ['先把技术说明也送过去。', '有消息再通知我。'],
      action: '制作山地运输架',
      decision: '锁定三件',
      reports: ['运输架送审编号松树十七号'],
    },
    {
      project: 'S1',
      source: '请交付雪地运输架四件。',
      raw: ['当心涂层脱落。'],
      action: '运送四件',
      reports: [],
    },
  ],
};
const answer = {
  target: 1,
  scope: 'S2',
  change: 'progresses',
  current: '还有一件在改',
  origin: '山地运输架三件',
  next: '继续修改余下一件',
};
describe('G12 跨会业务理解', () => {
  it('同场同候选且逐项字符等额，A 看不到目标编号，B 看不到结构化背景，排除答案和内部标识', () => {
    const t = makeTrial({
      ...input,
      answer,
      workspace: 'secret',
      options: input.options.map((o) => ({ ...o, id: 'secret' })),
    } as Material);
    expect(t.A.options).toEqual([]);
    expect(t.A.current).toEqual(t.C.current);
    expect(t.B.options.map((o) => JSON.stringify(o).length)).toEqual(
      t.C.options.map((o) => JSON.stringify(o).length),
    );
    expect(t.C.options[0].detail).toContain('松树十七号');
    expect(JSON.stringify(t.B)).not.toContain('锁定');
    expect(JSON.stringify(t)).not.toMatch(/secret|progresses|继续修改/);
    expect(makeTrial(input).key).toBe(t.key);
  });
  it('选择必须由两端原话支持，摘要、伪引文、越界编号和错误范围不能充当证据', () => {
    const t = makeTrial(input);
    expect(verifyPrediction(t.C, answer)?.target).toBe(1);
    for (const patch of [
      { origin: '制作山地运输架' },
      { current: '全部完成' },
      { scope: 'S1' },
      { target: 2, scope: 'S1' },
      { target: 3 },
      { target: null },
      { change: 'unrelated' },
    ]) {
      expect(verifyPrediction(t.C, { ...answer, ...patch })).toBeNull();
    }
    expect(verifyPrediction(t.A, answer)).toBeNull();
  });
  it('人工参照须绑定盲卷与双端证据，漏标不作负例，重复、过期、伪造引文拒绝', () => {
    const t = makeTrial(input);
    const sheet = blindSheet([t]);
    expect(JSON.stringify(sheet)).not.toContain('progresses');
    const label = { key: t.key, ...answer };
    expect(applyLabels([t], []).size).toBe(0);
    expect(applyLabels([t], [label]).get(t.key)?.target).toBe(1);
    for (const invalid of [[label, label], [{ ...label, key: 'old' }], [{ ...label, origin: '假证据' }]])
      expect(() => applyLabels([t], invalid)).toThrow();
  });
  it('分开报告参照、拒判、无依据输出和误结项，缺分母不能显示通过', () => {
    const t = makeTrial(input);
    const labels = applyLabels([t], [{ key: t.key, ...answer }]);
    const results = new Map([[t.key, { A: null, B: { ...answer, change: 'completes' }, C: answer }]]);
    const stats = scoreTrials([t], labels, results);
    expect(stats.C).toMatchObject({ hits: 1, correctChange: 1, precision: 1, recall: 1, scopeHits: 1 });
    expect(stats.B).toMatchObject({ hits: 1, falseComplete: 1, correctChange: 0 });
    expect(stats.A.precision).toBeNull();
    expect(scoreTrials([t], new Map(), results).C).toMatchObject({
      unlabelled: 1,
      precision: null,
      recall: null,
    });
  });
});

function meeting(id: string, at: number, text: string, project: string): Frame {
  return {
    ws: 'w',
    id,
    group: id,
    at,
    known: at,
    projects: [project],
    people: [],
    turns: [
      { n: 1, text, speaker: null },
      { n: 2, text: '下周再约大家一起碰一下最后的时间。', speaker: null },
    ],
    events: [],
    actions: [{ id: id + '-action', text, known: at, anchors: [1], refs: [{ turn: 1, quote: text }] }],
  };
}
it('盲取同一组候选，隐藏本场项目与账本，未来和跨工作区资料不得改变对照', () => {
  const a = meeting('old', 1, '周三提交山地运输架设计图纸。', 'alpha'),
    b = meeting('old2', 2, '周三提交山地运输架报价明细。', 'beta');
  const now = meeting('current', 3, '周三提交山地运输架设计图纸，今天已经签收。', 'gamma');
  const expected = buildQuestion(now, [a, b]);
  expect(expected?.trial.C.options).toHaveLength(2);
  const changed = {
    ...now,
    projects: ['alpha'],
    events: [
      { id: 'old-action', known: 3, turn: 1, quote: '今天已经签收', status: 'active', rel: 'completes' },
    ],
  };
  const future = meeting('future', 4, a.turns[0].text, 'later');
  expect(buildQuestion(changed, [future, { ...future, ws: 'other', at: 2 }, a, b, now])).toEqual(expected);
  expect(JSON.stringify(expected?.trial)).not.toMatch(/alpha|beta|gamma|old-action|completes/);
  expect(sampleQuestions([a, b, now], 'w', new Set(['current'])).some((q) => q.meetingId === 'current')).toBe(
    false,
  );
  expect(sampleQuestions([a, b, now], 'w', new Set())).toHaveLength(1);
});
it('无关为已判明的负例，错误绑定计入精确率分母', () => {
  const t = makeTrial(input);
  const label = { key: t.key, ...answer };
  const no = { ...label, target: null, change: 'unrelated', origin: '', scope: null };
  expect(applyLabels([t], [no]).get(t.key)?.target).toBeNull();
  const out = scoreTrials([t], applyLabels([t], [no]), new Map([[t.key, { A: null, B: null, C: answer }]]));
  expect(out.C).toMatchObject({ hits: 0, selected: 1, precision: 0, recall: null });
});

it('任务候选与项目候选分开截断，目标归属仅在取完候选后计分，隔离无前序、无参照与跨租户', () => {
  const text = '交付山地运输架设计图纸';
  const history = [
    meeting('old', 1, text, 'correct'),
    ...['a', 'b', 'c'].map((id, i) => meeting(id, i + 2, text, 'same')),
  ];
  const now = meeting('new', 6, text, 'hidden');
  const foreign = { ...now, ws: 'else', id: 'foreign' };
  const labels = new Map([
    ['new', 'correct'],
    ['foreign', 'correct'],
    ['old', 'correct'],
  ]);
  expect(projectReach([...history, now, foreign], 'w', labels)).toMatchObject({
    manual: 2,
    noPrior: 1,
    taskTop3: 0,
    projectTop3: 1,
    first: 0,
    unlabelled: 3,
  });
});

it('冻结后不允许改写证据或在组间偷换候选，双人盲审分歧和漏标均单独报告', () => {
  const t = makeTrial(input);
  expect(checkedTrial(t)).toEqual(t);
  expect(() => checkedTrial({ ...t, B: t.A })).toThrow();
  const yes = { key: t.key, ...answer };
  const no = { ...yes, target: null, scope: null, change: 'unrelated', origin: '' };
  expect(consensus([t], [yes], [no])).toMatchObject({ disputed: 1, missing: 0 });
  expect(consensus([t], [yes], [])).toMatchObject({ disputed: 0, missing: 1 });
  expect(consensus([t], [yes], [{ ...yes, next: '' }]).agreed.size).toBe(1);
  const frozen = fictionalTrials();
  expect(frozen.labels.size).toBe(12);
  for (const trial of frozen.trials) expect(checkedTrial(trial)).toEqual(trial);
});

it('对照建议不能仅凭两项共有的原话或相邻回应绑定', () => {
  const { C } = makeTrial(input);
  const group = { ids: ['a', 'b'], turns: [2, 3], sources: [1, 1], packet: C };
  expect(compareReading(group, answer)).toMatchObject({ commitmentId: 'a', next: null });
  const shared = { ...C, options: C.options.map((o) => ({ ...o, source: '同一段原话' + o.source })) };
  expect(compareReading({ ...group, packet: shared }, { ...answer, origin: '同一段原话' })).toEqual({
    change: 'uncertain',
  });
  expect(
    compareReading({ ...group, packet: { ...C, current: ['无关的提议', ...C.current] } }, answer),
  ).toEqual({ change: 'uncertain' });
});
