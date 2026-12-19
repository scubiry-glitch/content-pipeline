import { it, expect } from 'vitest';
import { guideRound, gradeRound } from '../../../experiments/scope/meeting-guide-trial.js';
import { memoryTrial } from '../../../experiments/scope/meeting-memory-fixture.js';
const words = (x: string) => [x.length, 1];
it('同轮只改变指引和证据窗口，所有条件均隔离未来事件和答案', () => {
  for (let i = 0; i < 5; i++) {
    const s = guideRound(i, words);
    expect(s.A.history).toEqual(s.B.history);
    expect(s.C.history).toEqual(s.D.history);
    expect(s.C.history.length).toBe(Math.min(6 * (i + 1), 24));
    expect(s.A.history.length).toBeLessThanOrEqual(8);
    for (const variant of Object.values(s)) {
      expect(variant.prompt).not.toContain('答案表');
      expect(variant.prompt).not.toContain('expected');
      expect(variant.prompt).toContain('证据不足');
      expect(variant.history.every(([n]) => n <= Math.min(6 * (i + 1), 24))).toBe(true);
    }
  }
  expect(() => guideRound(5, words)).toThrow();
});
it('无参照、错绑和漏选不混算，错引或空引不能当作有证据的命中', () => {
  const s = guideRound(0, words);
  const rows = [
    [1, 'A', [1]],
    [2, 'B', [2]],
    [3, 'C', [33]],
    [4, '?', [4]],
    [5, 'F', []],
    [6, 'B', [5]],
    [7, 'E', [1]],
    [8, '+', []],
  ];
  expect(gradeRound(0, s.C, rows)).toMatchObject({
    hit: 4,
    supported: 2,
    conflict: 1,
    missed: 1,
    newBusiness: 1,
    falseBind: 1,
    invented: 1,
  });
  expect(gradeRound(0, { ...s.C, history: [] }, rows).supported).toBe(0);
  expect(() => gradeRound(0, s.C, [...rows.slice(1), rows[1]])).toThrow();
  expect(gradeRound(0, s.C, rows)).toMatchObject(memoryTrial().score(0, 'history', [], rows));
});

it('真实 Stage 1 解析后按交付物和项目双重校验，不把引文无法复核的委托计入', async () => {
  const { stageInputs, checkStage } = await import('../../../experiments/scope/meeting-guide-stage.js');
  const inputs = stageInputs(false);
  expect(inputs).toHaveLength(12);
  expect(inputs[0].user).toEqual(stageInputs(true)[0].user);
  expect(inputs[0].system).not.toEqual(stageInputs(true)[0].system);
  const answer = (project: string) =>
    JSON.stringify({
      commitments: [
        {
          localId: 'C1',
          owner: null,
          text: '制作东门导向牌',
          anchorTurns: [1],
          quote: '东门导向牌',
          mandate: {
            deliverable: '东门导向牌',
            project,
            quote: '雾岛工程的东门导向牌由岚羽厂制作，纸桥社验收',
            turn: 1,
          },
        },
      ],
    });
  expect(await checkStage(0, answer('雾岛工程'))).toMatchObject({ hit: true });
  expect(await checkStage(0, answer('云湾工程'))).toMatchObject({ hit: false });
});

it('回标按时间切开相同批次和副本，拿掉参照时同步隐藏对应档案', async () => {
  const { historyCases, compareHistory } = await import(
    '../../../experiments/scope/meeting-guide-history.js'
  );
  const catalog = ['东库', '南站', '新城'];
  const row = {
    date: '2025-01-01',
    batch: '1',
    family: 'one',
    facts: ['运动场改造'],
    project: '东库',
    id: '1',
    links: [],
  };
  const target = { ...row, id: '2', batch: '2', family: 'two', date: '2025-03-01', facts: ['周四验收'] };
  const cases = historyCases(
    [
      row,
      { ...row, id: '3', family: 'two', facts: ['同内容副本'] },
      { ...row, id: '4', batch: '2', facts: ['本批泄漏'] },
      { ...row, id: '5', date: '2025-05-01', facts: ['以后补录'] },
      target,
    ],
    catalog,
  );
  const last = cases.at(-1)!;
  expect(last.C.full).toContain('运动场改造');
  expect(last.C.full).not.toMatch(/同内容副本|本批泄漏|以后补录/);
  expect(last.C.missing).not.toContain('运动场改造');
  expect(last.C.missing).not.toContain('东库');
  expect(last.A.full).toBe(last.B.full);
  expect(last.C.full).toBe(last.D.full);
  expect(compareHistory([last], ['0', 'A'])).toMatchObject({ abstain: 1, forced: 1 });
  expect(() => compareHistory([last], ['0'])).toThrow();
});
it('模板变体只改决议与承诺的格式，缺证不得补项目，原版提示独立保留', async () => {
  const { stageInputs } = await import('../../../experiments/scope/meeting-guide-stage.js');
  const original = stageInputs(false)[0],
    explicit = stageInputs(true, true)[0];
  expect(explicit.user).toBe(original.user);
  expect(explicit.system.match(/"mandate":/g)).toHaveLength(2);
  expect(explicit.system).toContain('不明确时填 null');
  expect(stageInputs(false)[0]).toEqual(original);
});
it('选项倒序时，同一个项目用对应的新字母计分', async () => {
  const { historyCases } = await import('../../../experiments/scope/meeting-guide-history.js');
  const rows = [
    { date: '2026-01-01', batch: '1', family: 'x', project: '工程甲', id: 't', facts: ['验收'], links: [] },
  ];
  const normal = historyCases(rows, ['工程甲', '工程乙'])[0],
    flip = historyCases(rows, ['工程甲', '工程乙'], true)[0];
  expect(normal.answer).not.toBe(flip.answer);
  expect(normal.C.missing).toBe(flip.C.missing);
});
it('专门复核委托仅附加到已有的行动，不能改动原节点或借用另一条引文', async () => {
  const { checkStage, attachReview } = await import('../../../experiments/scope/meeting-guide-stage.js');
  const quote = '雾岛工程的东门导向牌由岚羽厂制作，纸桥社验收';
  const raw = JSON.stringify({
    commitments: [{ localId: 'C1', text: '制作导向牌', owner: null, quote, anchorTurns: [1] }],
  });
  const response = { id: 'C1', project: '雾岛工程', deliverable: '东门导向牌', turn: 1, quote };
  expect((await checkStage(0, attachReview(raw, response))).hit).toBe(true);
  expect(attachReview(raw, { ...response, id: 'D99' })).toBe(raw);
  expect(attachReview(raw, { ...response, text: '任意修改' })).toBe(raw);
  expect(attachReview(raw, { id: null })).toBe(raw);
});

it('必要依据可见率单独计，与模型选对合同的次数分开', () => {
  const trial = memoryTrial();
  expect(trial.available(0, new Set([1, 2, 4]))).toBe(3);
  expect(trial.available(1, new Set([11]))).toBe(0);
  expect(trial.available(1, new Set([4, 11]))).toBe(1);
  expect(trial.available(4, new Set([1, 2, 3, 4, 7, 11, 14, 15]))).toBe(6);
});

it('冻结虚构题两种顺序的响应，逐组核对选对项目、引用和负例', async () => {
  const { default: fixed } = await import('./fixtures/scope-guide-deepseek.json');
  expect(fixed).toHaveLength(40);
  const trial = memoryTrial();
  for (const k of [0, 1])
    for (const arm of ['A', 'B', 'C', 'D']) {
      const rows = fixed.filter(([direction, , group]) => direction === k && group === arm);
      expect(rows.map((r) => r[1]).sort()).toEqual([0, 1, 2, 3, 4]);
      let hit = 0,
        proof = 0,
        opportunity = 0,
        negative = 0;
      for (const [, i, , keys, answers] of rows) {
        const round = Number(i);
        const ids = new Set(keys as number[]);
        const all = trial.inputs(round).history;
        const history = all.filter(([n]) => ids.has(n));
        expect(history).toHaveLength(ids.size);
        if (arm === 'D' || arm === 'C') expect(history).toEqual(all);
        const score = gradeRound(round, { prompt: '', history }, answers);
        hit += score.hit;
        proof += score.supported;
        opportunity += trial.available(round, ids);
        negative += score.newBusiness + score.unclear;
        expect(score.invented).toBe(0);
      }
      expect(negative).toBe(9);
      const expected =
        arm === 'A'
          ? [
              [18, 15, 15],
              [17, 14, 15],
            ]
          : arm === 'B'
            ? [
                [16, 14, 15],
                [17, 14, 15],
              ]
            : [
                [31, 29, 31],
                [31, 29, 31],
              ];
      expect([hit, proof, opportunity]).toEqual(expected[k]);
    }
});

it('复核示例独立于测题，只加示例、不提供当前项目候选或答案', async () => {
  const { reviewInputs } = await import('../../../experiments/scope/meeting-guide-stage.js');
  const raw = Array(12).fill('{"decisions":[]}');
  const plain = reviewInputs(raw),
    extra = reviewInputs(raw, true);
  expect(extra.map((x) => x.user)).toEqual(plain.map((x) => x.user));
  expect(extra[0].system).toContain('船闸工程');
  expect(extra[0].system).not.toContain('雾岛工程');
});
