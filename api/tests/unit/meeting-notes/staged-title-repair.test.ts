import { describe, expect, it, vi } from 'vitest';
import type { Stage0Result } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { repairStagedTitle, stagedTitleEvidence } from '../../../src/modules/meeting-notes/titles/stagedTitleRepair.js';

const source = {
  turns: [
    { n: 1, text: '好。' },
    { n: 2, text: '先聊一下项目的基本情况。' },
    { n: 30, text: '国企项目的资源获取要和投拓激励一起讨论，按照角色贡献分佣金。' },
  ], speakers: [], people: [], entities: [],
} as unknown as Stage0Result;

describe('staged title repair', () => {
  it('prioritizes decision evidence even when it occurs late in the source', () => {
    expect(stagedTitleEvidence(source, new Set([30, 2])).map(e => e.turn)).toEqual([30, 2]);
  });

  it('uses substantive source turns when structured anchors are unavailable', () => {
    expect(stagedTitleEvidence(source, new Set()).map(e => e.turn)).toEqual([2, 30]);
    expect(stagedTitleEvidence(source, new Set([999])).map(e => e.turn)).toEqual([2, 30]);
  });

  it('repairs only the title with one call and verified source phrases', async () => {
    const completeWithSystem = vi.fn(async (_system: string, _user: string) => JSON.stringify({ titlePhrases: [
      { turn: 30, text: '国企项目' }, { turn: 30, text: '投拓激励' },
    ] }));
    const result = await repairStagedTitle({ completeWithSystem }, source, stagedTitleEvidence(source, new Set([30])));
    expect(result).toEqual({ state: 'candidate_found', candidate: { topic: '国企项目与投拓激励', turns: [30, 30] }, calls: 1 });
    expect(completeWithSystem).toHaveBeenCalledTimes(1);
    expect(completeWithSystem.mock.calls[0]?.[1]).not.toContain('先聊一下');
  });

  it.each([
    [{ turn: 30, text: '合作已经正式签约' }],
    [{ turn: 2, text: '国企项目投拓激励' }],
    [{ turn: 30, text: '合作' }],
    [],
  ])('does not promote an unsupported or generic title', async phrases => {
    const completeWithSystem = vi.fn(async () => JSON.stringify({ titlePhrases: phrases }));
    expect(await repairStagedTitle({ completeWithSystem }, source, stagedTitleEvidence(source, new Set([30]))))
      .toEqual({ state: 'needs_evidence', candidate: null, calls: 1 });
    expect(completeWithSystem).toHaveBeenCalledTimes(1);
  });

  it('does not call a model without source evidence', async () => {
    const completeWithSystem = vi.fn();
    expect(await repairStagedTitle({ completeWithSystem }, source, [])).toEqual({ state: 'needs_evidence', candidate: null, calls: 0 });
    expect(completeWithSystem).not.toHaveBeenCalled();
  });

  it('retains a control status without exposing provider errors or raw responses', async () => {
    const completeWithSystem = vi.fn(async () => { throw Error('private provider payload'); });
    const result = await repairStagedTitle({ completeWithSystem }, source, stagedTitleEvidence(source, new Set([30])));
    expect(result).toEqual({ state: 'failed', candidate: null, calls: 1 });
    expect(JSON.stringify(result)).not.toContain('private');
  });
});
