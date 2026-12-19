import { egressPayloadHash } from '../../../src/kernel/egress/gate.js';
import { expect, it } from 'vitest';
import fixed from './fixtures/scope-memory-deepseek.json';
import { versionTrial } from '../../../experiments/scope/meeting-memory-versions.js';
const updates = fixed.update.map((r) => r.answer);
it('reconstructs independent versions, without old text in current-only or quiz answers in either arm', () => {
  const trial = versionTrial(updates);
  const now = JSON.parse(trial.prompt(false).split('\n')[1]);
  const history = JSON.parse(trial.prompt(true).split('\n')[1]);
  expect(now.档案.map((s: unknown[]) => s[0])).toEqual([4]);
  expect(history.档案.map((s: unknown[]) => s[0])).toEqual([1, 2, 3, 4]);
  expect(now.问题).toEqual(history.问题);
  expect(now.问题).toHaveLength(8);
  expect(JSON.stringify(now.问题)).not.toMatch(/岚石|栖墨|杏舟|远螺|双汀|陶丘/);
  expect(JSON.stringify(now.档案)).not.toContain('批量验收从栖墨划入');
  expect(JSON.stringify(history.档案)).toContain('批量验收从栖墨划入');
});
it('checks period-specific evidence independently of the selected contract', () => {
  const trial = versionTrial(updates);
  const rows = [
    [1, 'E', 3],
    [2, 'B', 3],
    [3, '?', 0],
    [4, 'C', 3],
    [5, 'A', 4],
    [6, '+', 0],
    [7, 'F', 4],
    [8, 'D', 2],
  ];
  expect(trial.score(true, rows)).toEqual({
    hit: 6,
    conflict: 0,
    abstain: 0,
    period: 5,
    control: 2,
    unseen: 0,
  });
  expect(trial.score(false, rows).unseen).toBe(4);
  expect(() => trial.score(true, rows.slice(0, 7))).toThrow();
  expect(() =>
    trial.score(
      true,
      rows.map((r) => [1, ...r.slice(1)]),
    ),
  ).toThrow();
  expect(() => versionTrial(updates.slice(1))).toThrow();
});
it('replays two isolated fictional calls with identical questions and different history depth', () => {
  const trial = versionTrial(updates);
  const results = [
    [
      'a9c75d6e0aca84233f562d951fac6e20bdefccdfaaf6c1a13a7508ddc9b1cf04',
      [
        [1, 'E', 4],
        [2, 'B', 4],
        [3, 'B', 4],
        [4, 'D', 4],
        [5, 'B', 4],
        [6, '+', 0],
        [7, 'F', 4],
        [8, 'D', 4],
      ],
    ],
    [
      '7cd81c8d07ca18edc1200d17985315d57aa850c4ae2995501be6de10ec737860',
      [
        [1, 'E', 3],
        [2, 'B', 3],
        [3, '?', 0],
        [4, 'C', 3],
        [5, 'A', 2],
        [6, '+', 0],
        [7, 'F', 4],
        [8, 'D', 2],
      ],
    ],
  ] as const;
  results.forEach(([hash, answer], i) => {
    const all = i === 1;
    expect(
      egressPayloadHash({
        channel: 'document_enrichment',
        destination: 'pi/bella/deepseek-v4.1-flash',
        payloadSummary: JSON.stringify({
          sys: '只处理虚构的中文业务推理题，严格按要求输出 JSON。',
          prompt: trial.prompt(all),
        }),
      }),
    ).toBe(hash);
    expect(trial.score(all, answer)).toEqual({
      hit: all ? 6 : 4,
      conflict: all ? 0 : 2,
      abstain: 0,
      period: all ? 6 : 1,
      control: all ? 2 : 1,
      unseen: 0,
    });
  });
});
