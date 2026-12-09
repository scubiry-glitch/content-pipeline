// 图谱页信噪比纯函数测试：行内信号裁剪 / 异常行判定 / 诊断分组
import { describe, it, expect } from 'vitest';
import { INLINE_FLAGS, groupDiagnostics, inlineFlags, isAbnormalLine } from './graphDiagnostics';
import type { DiagnosticFlag } from './graphModel';

function counts(overrides: Partial<Record<DiagnosticFlag, number>> = {}) {
  return {
    diagnostics: {
      new: 3,
      active: 8,
      stable: 6,
      dirty: 2,
      split_review: 1,
      anchor_candidate: 1,
      archived: 3,
      okr_candidate: 2,
      ...overrides,
    },
  };
}

describe('行内信号裁剪', () => {
  it('行内只保留异常档（脏归属 / 疑似分裂）', () => {
    expect([...INLINE_FLAGS]).toEqual(['dirty', 'split_review']);
    expect(inlineFlags({ flags: ['active', 'okr_candidate'] })).toEqual([]);
    expect(inlineFlags({ flags: ['dirty', 'new'] })).toEqual(['dirty']);
    expect(inlineFlags({ flags: ['anchor_candidate', 'split_review', 'stable'] })).toEqual(['split_review']);
  });

  it('异常行判定与行内可见标志一致', () => {
    expect(isAbnormalLine({ flags: ['dirty'] })).toBe(true);
    expect(isAbnormalLine({ flags: ['split_review', 'active'] })).toBe(true);
    expect(isAbnormalLine({ flags: ['new', 'active', 'stable', 'archived', 'anchor_candidate', 'okr_candidate'] })).toBe(false);
    expect(isAbnormalLine({ flags: [] })).toBe(false);
  });
});

describe('诊断分组', () => {
  it('「需要处理」只收脏归属/疑似分裂，且仅 count>0 才出现', () => {
    const groups = groupDiagnostics(counts());
    expect(groups.attention.label).toBe('需要处理');
    expect(groups.attention.chips.map((c) => [c.key, c.count, c.tone])).toEqual([
      ['dirty', 2, 'warn'],
      ['split_review', 1, 'warn'],
    ]);

    const quiet = groupDiagnostics(counts({ dirty: 0, split_review: 0 }));
    expect(quiet.attention.chips).toEqual([]);

    const onlySplit = groupDiagnostics(counts({ dirty: 0 }));
    expect(onlySplit.attention.chips.map((c) => c.key)).toEqual(['split_review']);
  });

  it('「机会」固定为强候选/可升级 OKR 两项（indigo tone）', () => {
    const groups = groupDiagnostics(counts({ anchor_candidate: 0, okr_candidate: 0 }));
    expect(groups.opportunity.label).toBe('机会');
    expect(groups.opportunity.chips.map((c) => [c.key, c.count, c.tone])).toEqual([
      ['anchor_candidate', 0, 'accent'],
      ['okr_candidate', 0, 'accent'],
    ]);
  });

  it('「状态」按 新芽/活跃/稳定/归档 收成一项并给出折叠文案', () => {
    const groups = groupDiagnostics(counts());
    expect(groups.status.chips.map((c) => c.key)).toEqual(['new', 'active', 'stable', 'archived']);
    expect(groups.statusSummary).toBe('状态（新芽 3 · 活跃 8 · 稳定 6 · 归档 3）');
  });

  it('负数与缺失计数按 0 处理，不会伪造异常', () => {
    const groups = groupDiagnostics(counts({ dirty: -4, split_review: 0, new: Number.NaN }));
    expect(groups.attention.chips).toEqual([]);
    expect(groups.status.chips[0].count).toBe(0);
  });
});
