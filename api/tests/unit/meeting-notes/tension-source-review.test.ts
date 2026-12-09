import { describe, expect, it } from 'vitest';
import { reviewedTensionFields, tensionCardFingerprint } from '../../../src/modules/meeting-notes/l3/tensionSourceReview.js';
import type { TensionSourceReview } from '../../../src/modules/meeting-notes/l3/tensionSourceReview.js';

const card = {
  topic: '开放试点的条件',
  summary: '手工保存的摘要',
  between: ['p1'],
  moments: [{ text: '需要等审批。', who: 'p1' }],
};
const review: TensionSourceReview = {
  kind: 'reported',
  note: '乙方意见由甲方转述。',
  parties: ['甲方', '乙方'],
  evidence: [
    { line: 7, party: '甲方', speaker: '甲方', quote: '希望先开放试点。' },
    { line: 8, party: '乙方', speaker: '甲方', reported: true, quote: '他们反馈需要等审批。' },
  ],
};
const stored = { fingerprint: tensionCardFingerprint(card, 'run-1'), review };

describe('张力卡原文核对', () => {
  it('保留直接发言和转述各自的出处，兼容 JSONB 的对象键排序', () => {
    const reordered = { ...card, moments: [{ who: 'p1', text: '需要等审批。' }] };
    const result = reviewedTensionFields(reordered, 'run-1', stored);
    expect(result?.display_between).toEqual(['甲方', '乙方']);
    expect(result?.display_moments).toEqual([
      { who: '甲方', quote: '希望先开放试点。', sourceLine: 7, reported: false },
      { who: '乙方', quote: '他们反馈需要等审批。', sourceLine: 8, reported: true },
    ]);
    expect(result?.source_review.evidence[1].speaker).toBe('甲方');
    expect(card.between).toEqual(['p1']);
  });

  it('同一议题换版本、改绑定或修改证据后，原核对结果不能覆盖新卡片', () => {
    expect(reviewedTensionFields(card, 'run-2', stored)).toBeUndefined();
    expect(reviewedTensionFields({ ...card, between: ['p2'] }, 'run-1', stored)).toBeUndefined();
    expect(reviewedTensionFields({ ...card, moments: [] }, 'run-1', stored)).toBeUndefined();
    expect(reviewedTensionFields(card, 'run-1', null)).toBeUndefined();
  });

  it('没有原始材料时保留旧摘要与引文，并给页面明确的材料状态', () => {
    const insufficient: TensionSourceReview = {
      kind: 'no_source', note: '原始材料缺失。', parties: [], evidence: [],
    };
    const fields = reviewedTensionFields(card, 'run-1', { ...stored, review: insufficient });
    expect({ ...card, ...fields }).toMatchObject({ summary: card.summary, moments: card.moments, source_review: insufficient });
    expect(fields?.display_moments).toBeUndefined();
  });
});
