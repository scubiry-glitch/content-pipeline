/**
 * ADR-006 P6.16：每周反思提示——不拿守约率评判人、不把本人写成第三人 / 交办对象
 */
import { describe, expect, it } from 'vitest';
import { balconyPromptPrompt } from '../../../src/modules/ceo/prompts/balcony-prompt.js';
import type { PromptCtx } from '../../../src/modules/ceo/prompts/types.js';

const ctx = { extra: { selfName: '赵一濛', question: 'q', weekStart: '2026-12-07' } } as unknown as PromptCtx;
const check = (text: string) => balconyPromptPrompt.qualityChecks.map((c) => c({ prompt_text: text }, ctx)).filter(Boolean);

describe('每周反思提示质量校验', () => {
  it('出现本人姓名或守约率被拒收', () => {
    expect(check('2026-12-07 你开了 4 场会，赵一濛守约率仅4%，你习惯把落地事项交给他们。')).toHaveLength(2);
  });
  it('第二人称、事实陈述通过', () => {
    expect(check('2026-12-07 你开了 4 场会，T+3 结算在其中 3 场被提起，至今没有定论。')).toEqual([]);
  });
  it('userPrompt 告诉模型「你」是谁', () => {
    expect(balconyPromptPrompt.userPrompt(ctx)).toContain('self（即「你」）: 赵一濛');
  });
});
