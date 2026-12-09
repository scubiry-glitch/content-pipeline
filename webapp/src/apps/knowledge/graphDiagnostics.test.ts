// 图谱页信噪比纯函数测试：行内信号裁剪 / 异常行判定 / 诊断分组
import { describe, it, expect } from 'vitest';
import { INLINE_FLAGS, inlineFlags, isAbnormalLine } from './graphDiagnostics';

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
