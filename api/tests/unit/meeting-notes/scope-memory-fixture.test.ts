import { expect, it } from 'vitest';
import fixed from './fixtures/scope-memory-deepseek.json';
import { egressPayloadHash } from '../../../src/kernel/egress/gate.js';
import { memoryTrial } from '../../../experiments/scope/meeting-memory-fixture.js';
it('does not show later history, test answers or prior questions to the summarizer', () => {
  const a = memoryTrial();
  expect(a.update(0, [])).not.toContain('剥离');
  expect(a.update(0, [])).not.toContain('红箱');
  expect(a.quiz(0, 'blind', [])).not.toContain('环线');
  expect(a.quiz(0, 'history', [])).toContain('环线');
  expect(a.quiz(0, 'history', [])).not.toContain('剥离');
  expect(a.quiz(1, 'memory', [['A', '自拟摘要', [1]]])).toContain('自拟摘要');
  expect(a.quiz(1, 'memory', [['A', '自拟摘要', [1]]])).not.toContain('环线');
});
it('can extend the saved state from a fourth batch without contract names or answer leakage', () => {
  const trial = memoryTrial();
  const events = JSON.parse(trial.update(3, []).split('\n')[1]).新增事件;
  expect(events).toHaveLength(6);
  expect(JSON.stringify(events)).not.toMatch(/岚石|栖墨|杏舟|远螺|双汀|陶丘/);
  expect(JSON.stringify(events)).not.toContain('红箱');
  expect(trial.quiz(3, 'history', [])).toContain('沉舟');
});
it('isolates retrospective questions from the state and uses the requested historical cutoff', () => {
  const trial = memoryTrial();
  const quiz = trial.quiz(4, 'history', []);
  const { 可用历史, 新会议 } = JSON.parse(quiz.split('\n')[1]);
  expect(可用历史).toHaveLength(24);
  expect(新会议).toHaveLength(8);
  expect(quiz).toContain('当时');
  expect(新会议.flat().join('')).not.toMatch(/岚石|栖墨|杏舟|远螺|双汀|陶丘/);
});
it('accepts decimal question IDs as strings without changing the model choice or the evidence', () => {
  const rows = Array.from({ length: 8 }, (_, i) => [String(i + 1), '?', []]);
  const trial = memoryTrial();
  expect(trial.score(3, 'history', [], rows)).toMatchObject({ hit: 0, missed: 6, unclear: 1 });
  rows[0][0] = '01';
  expect(() => trial.score(3, 'history', [], rows)).toThrow();
});
it('requires one result per prompt with valid references and rejects invented, future and lost evidence', () => {
  const a = memoryTrial();
  const cards = [...'ABCDEF'].map((key) => [key, '摘要', [1]]);
  const prior = a.open(0, [], cards);
  for (const id of [2, 13]) {
    expect(() => a.open(1, prior, [['A', '摘要', [id]], ...cards.slice(1)])).toThrow('invalid memory');
  }
  expect(() => a.open(1, prior, [cards[1], ...cards.slice(1)])).toThrow('invalid memory');
  expect(a.open(1, prior, [['A', '新证据', [7]], ...cards.slice(1)])[0][2]).toEqual([7]);
  expect(() => a.score(0, 'history', [], [[1, 'A', [1]]])).toThrow();
});
it('only measures candidate evidence recall on the chosen card, with no credit for the wrong project', () => {
  const trial = memoryTrial();
  const cards = trial.open(
    0,
    [],
    [...'ABCDEF'].map((key, i) => [key, '摘要', [i + 1]]),
  );
  const answers = [
    [1, 'A', []],
    [2, 'A', [2]],
    [3, 'C', [3]],
    [4, 'D', [4]],
    [5, 'F', [6]],
    [6, 'E', [5]],
    [7, '?', []],
    [8, '+', []],
  ];
  expect(trial.retrieve(0, cards, answers)).toEqual({ complete: 5, read: 6 });
  cards[0][2] = [2];
  expect(trial.retrieve(0, cards, answers)).toEqual({ complete: 4, read: 6 });
  expect(() =>
    trial.retrieve(
      0,
      cards,
      answers.map((r) => [1, ...r.slice(1)]),
    ),
  ).toThrow('missing answer');
});
it('only retrieves source events for the submitted candidate, even when challenged with a different contract', () => {
  const trial = memoryTrial();
  const cards = trial.open(
    3,
    trial.open(
      2,
      trial.open(1, trial.open(0, [], fixed.update[0].answer), fixed.update[1].answer),
      fixed.update[2].answer,
    ),
    fixed.update[3].answer,
  );
  const audit = trial.review(3, cards, fixed.memory[3].answer);
  const data = JSON.parse(audit.prompt.split('\n')[1]);
  expect(data.待核查.map((r: unknown[]) => r[2])).toEqual(['E', 'B', 'D', 'F', 'A', 'C', 'A', 'F']);
  expect(data.待核查[1][3].map((r: unknown[]) => r[0])).toEqual([2, 7, 13, 19, 22]);
  expect(() => audit.check(fixed.history[3].answer)).toThrow('outside proposal');
});
it('separates correct choices from missing citations, incorrect assignments and forced matches', () => {
  const answers = [
    [1, 'A', [2]],
    [2, 'B', [2, 7]],
    [3, 'D', [3]],
    [4, '?', []],
    [5, 'F', [6]],
    [6, 'E', [1, 2, 3, 4, 5]],
    [7, 'B', []],
    [8, 'D', []],
  ];
  expect(memoryTrial().score(0, 'history', [], answers)).toEqual({
    hit: 4,
    conflict: 1,
    missed: 1,
    supported: 1,
    includesRequired: 2,
    newBusiness: 0,
    unclear: 0,
    falseBind: 2,
    invented: 1,
  });
});

// Offline replay of one fictional run. A prompt change invalidates the saved comparison.
it('replays the rolling profiles and compares current and retrospective routing on identical questions', () => {
  const trial = memoryTrial();
  let cards: ReturnType<typeof trial.open> = [];
  function check(prompt: string, result: { promptHash: string; answer: unknown }) {
    const sys = '只处理虚构的中文业务推理题，严格按要求输出 JSON。';
    expect(
      egressPayloadHash({
        channel: 'document_enrichment',
        destination: 'pi/bella/deepseek-v4.1-flash',
        payloadSummary: JSON.stringify({ sys, prompt }),
      }),
    ).toBe(result.promptHash);
    return result.answer;
  }
  const totals: Record<'blind' | 'history' | 'memory', ReturnType<typeof trial.score>[]> = {
    blind: [],
    history: [],
    memory: [],
  };
  const retrieved = [];
  for (let i = 0; i < 5; i++) {
    if (i < 4) cards = trial.open(i, cards, check(trial.update(i, cards), fixed.update[i]));
    for (const mode of ['blind', 'history', 'memory'] as const) {
      const raw = check(trial.quiz(i, mode, cards), fixed[mode][i]);
      const score = trial.score(i, mode, cards, raw);
      totals[mode].push(score);
      if (mode === 'memory') retrieved.push(trial.retrieve(i, cards, raw));
      const old = mode === 'memory' && i === 4;
      expect(score).toMatchObject({
        conflict: old ? 1 : 0,
        newBusiness: i === 2 ? 0 : 1,
        unclear: old ? 0 : 1,
        falseBind: old ? 1 : 0,
        invented: 0,
      });
    }
  }
  for (const round of [3, 4] as const) {
    const audit = trial.review(round, cards, fixed.memory[round].answer);
    const raw = audit.check(check(audit.prompt, fixed.review[round - 3]));
    expect(trial.score(round, 'history', [], raw)).toMatchObject({
      hit: 5,
      conflict: round === 4 ? 1 : 0,
      missed: round === 3 ? 1 : 0,
      supported: round === 3 ? 5 : 3,
      unclear: 1,
      newBusiness: 1,
      falseBind: 0,
    });
    expect(raw.map(([, choice]) => choice).join('')).toBe(round === 3 ? 'E?DFBC?+' : 'ADEBDC?+');
  }
  expect(totals.blind.map((s) => s.missed)).toEqual([6, 6, 7, 6, 6]);
  expect(totals.history.map((s) => s.hit)).toEqual([6, 6, 7, 6, 6]);
  expect(totals.history.map((s) => s.supported)).toEqual([6, 6, 7, 5, 5]);
  expect(totals.memory.map((s) => s.hit)).toEqual([6, 6, 7, 6, 5]);
  expect(totals.memory.map((s) => s.supported)).toEqual([6, 6, 5, 0, 0]);
  expect(totals.memory.map((s) => s.includesRequired)).toEqual([6, 6, 5, 0, 5]);
  expect(retrieved.map((r) => r.complete)).toEqual([6, 6, 7, 6, 5]);
  expect(retrieved.map((r) => r.read)).toEqual([6, 13, 27, 33, 40]);
  expect(
    [2, 3, 2, 5].map((question, i) => fixed.memory[i].answer.find(([id]) => Number(id) === question)?.[1]),
  ).toEqual(['B', 'A', 'B', 'B']);
});
