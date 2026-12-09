import { describe, expect, it } from 'vitest';
import { mergeMemberDates } from './storylinesModel';

describe('mergeMemberDates', () => {
  const detailMembers = [
    { kind: 'document', id: 'doc-1', title: '甲', at: null },
    { kind: 'document', id: 'doc-2', title: '乙', at: '2026-01-01' },
    { kind: 'meeting_question', id: 'q-1', title: '丙', at: undefined },
  ];
  const richMembers = [
    { kind: 'document', id: 'doc-1', at: '2026-03-15' },
    { kind: 'document', id: 'doc-2', at: '2026-02-02' },
    { kind: 'meeting_question', id: 'q-9', at: '2026-05-05' },
  ];

  it('用 richDetail 的日期补齐 detail 成员缺失的 at', () => {
    const merged = mergeMemberDates(detailMembers, richMembers);
    expect(merged[0].at).toBe('2026-03-15');
    expect(merged[2].at).toBeUndefined(); // rich 里没有 q-1，保持缺失
  });

  it('不覆盖 detail 已有的 at', () => {
    const merged = mergeMemberDates(detailMembers, richMembers);
    expect(merged[1].at).toBe('2026-01-01');
  });

  it('richMembers 为空时原样返回（浅拷贝）', () => {
    const merged = mergeMemberDates(detailMembers, null);
    expect(merged).toHaveLength(3);
    expect(merged[0].at).toBeNull();
    expect(merged).not.toBe(detailMembers);
  });

  it('rich 里全无日期时不改动成员', () => {
    const merged = mergeMemberDates(detailMembers, [{ kind: 'document', id: 'doc-1', at: null }]);
    expect(merged[0].at).toBeNull();
    expect(merged).toEqual(detailMembers);
  });

  it('同一成员多种 id 形态各自映射', () => {
    const merged = mergeMemberDates(detailMembers, [
      { kind: 'document', id: 'doc-1', at: 'A' },
      { kind: 'meeting_question', id: 'q-1', at: 'B' },
    ]);
    expect(merged.map((m) => m.at)).toEqual(['A', '2026-01-01', 'B']);
  });
});
