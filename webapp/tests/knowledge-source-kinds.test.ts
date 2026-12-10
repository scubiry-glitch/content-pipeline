import { describe, expect, it } from 'vitest';
import { SOURCE_KINDS, isSourceKind, sourceKindLabel } from '../src/apps/knowledge/sourceKinds';

// 成员来源类型清单：会议信号是第四类；子类型名称与服务端 storylines/signals.ts 一致
describe('知识库成员来源类型', () => {
  it('清单含会议信号，且只认清单内的值', () => {
    expect(SOURCE_KINDS).toEqual(['document', 'meeting_question', 'discussion', 'meeting_signal']);
    expect(isSourceKind('meeting_signal')).toBe(true);
    expect(isSourceKind('risk')).toBe(false);
    expect(isSourceKind(null)).toBe(false);
  });

  it('会议信号显示子类型，没有子类型时显示「会议信号」', () => {
    expect(sourceKindLabel('meeting_signal', 'commitment')).toBe('承诺');
    expect(sourceKindLabel('meeting_signal', 'decision')).toBe('决议');
    expect(sourceKindLabel('meeting_signal')).toBe('会议信号');
    expect(sourceKindLabel('meeting_signal', 'unknown-type')).toBe('会议信号');
  });

  it('其他类型沿用固定名称', () => {
    expect(sourceKindLabel('document')).toBe('文档');
    expect(sourceKindLabel('meeting_question')).toBe('会议问题');
    expect(sourceKindLabel('discussion')).toBe('群讨论');
  });
});
