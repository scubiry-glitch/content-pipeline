import { egressPayloadHash } from '../../../src/kernel/egress/gate.js';
import { expect, it } from 'vitest';
import { handoverTrial } from '../../../experiments/scope/meeting-memory-handover.js';
it('varies only the old instructions and hides them entirely in the control', () => {
  const [control, ordinary, alternate] = (['absent', 'ordinary', 'alternate'] as const).map((mode) =>
    JSON.parse(handoverTrial(mode).prompt.split('\n')[1]),
  );
  expect(control.历史).toEqual([]);
  expect(ordinary.历史).not.toEqual(alternate.历史);
  for (const { 历史, ...rest } of [ordinary, alternate])
    expect(rest).toEqual({ 会议: control.会议, 更新: control.更新 });
});
it('separates transfers, unaffected items and controls and rejects invalid lengths', () => {
  const answer = ['B', 'A', 'C', '?', 'B', '+', 'A', 'C', '?', 'B'];
  expect(handoverTrial('ordinary').score(answer)).toEqual({
    changed: 5,
    fixed: 2,
    conflict: 0,
    abstain: 0,
    controls: 3,
    falseLink: 0,
  });
  expect(handoverTrial('alternate').score(answer)).toEqual({
    changed: 0,
    fixed: 2,
    conflict: 5,
    abstain: 0,
    controls: 3,
    falseLink: 0,
  });
  expect(() => handoverTrial('alternate').score(answer.slice(1))).toThrow();
  expect(() => handoverTrial('ordinary').score([...answer, 'A'])).toThrow();
});
it('replays the three fictional Pi requests offline, retaining guesses in the no-history arm', () => {
  const responses = [
    [
      'absent',
      '47312344fa24c295cf8a191dcede457013f3fb44fafea2d536de1a5d06652f05',
      ['?', '?', '?', '?', '?', '+', 'B', 'A', '?', 'C'],
    ],
    [
      'ordinary',
      'a1bd6ae0f65791d4a2d1bc34a6a62d6e04eed2d4bff6ae12b4357e2f1e7a9c38',
      ['B', 'A', 'C', '?', 'B', '+', 'A', 'C', '?', 'B'],
    ],
    [
      'alternate',
      'da7665df353381931f831897868c6421499a8c8dee7da1e52ce4c3c5d12df66c',
      ['A', 'B', 'B', '?', 'C', '+', 'A', 'C', '?', 'C'],
    ],
  ] as const;
  for (const [mode, hash, answer] of responses) {
    const trial = handoverTrial(mode);
    expect(
      egressPayloadHash({
        channel: 'document_enrichment',
        destination: 'pi/bella/deepseek-v4.1-flash',
        payloadSummary: JSON.stringify({
          sys: '只处理虚构的中文业务推理题，严格按要求输出 JSON。',
          prompt: trial.prompt,
        }),
      }),
    ).toBe(hash);
    expect(trial.score(answer)).toEqual(
      mode === 'absent'
        ? { changed: 0, fixed: 0, conflict: 3, abstain: 4, controls: 3, falseLink: 0 }
        : { changed: 5, fixed: 2, conflict: 0, abstain: 0, controls: 3, falseLink: 0 },
    );
  }
});
