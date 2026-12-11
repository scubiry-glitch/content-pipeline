import { describe, expect, it } from 'vitest';
import { timelineMembers, type GraphMember } from './graphApi';

const m = (title: string, at: string | null): GraphMember => ({ kind: 'document', id: title, title, at });

describe('timelineMembers', () => {
  it('新的在上、同日按标题、无日期垫底，且不改原数组', () => {
    const input = [m('乙', null), m('b', '2026-12-01T00:00:00.000Z'), m('a', '2026-12-01T00:00:00.000Z'), m('c', '2026-12-10T00:00:00.000Z'), m('甲', null)];
    expect(timelineMembers(input).map((x) => x.title)).toEqual(['c', 'a', 'b', '甲', '乙']);
    expect(input[0].title).toBe('乙');
  });
});
