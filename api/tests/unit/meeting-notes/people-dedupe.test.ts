import { describe, it, expect } from 'vitest';
import { findDuplicatePairs, type DedupePerson } from '../../../src/modules/meeting-notes/review/peopleDedupe.js';

const P = (id: string, canonicalName: string, extra: Partial<DedupePerson> = {}): DedupePerson => ({
  id, canonicalName, aliases: [], personKind: 'person', workspaceId: 'ws', refs: 0, speakerMeetings: [], ...extra,
});
const byPair = (pairs: any[]) => Object.fromEntries(pairs.map((p) => [[p.a, p.b].sort().join('+'), p]));

describe('findDuplicatePairs', () => {
  it('同名三连 → 全部自动，target 为引用最多者', () => {
    const pairs = findDuplicatePairs([P('a', '王林', { refs: 1 }), P('b', '王林', { refs: 9 }), P('c', '王 林')]);
    const m = byPair(pairs);
    expect(m['a+b']).toMatchObject({ tier: 'exact', auto: true, target: 'b' });
    expect(m['b+c']).toMatchObject({ auto: true, target: 'b' });
  });

  it('NFKC 变体（阿⽢ / 阿甘）自动', () => {
    const [p] = findDuplicatePairs([P('a', '阿⽢'), P('b', '阿甘', { refs: 2 })]);
    expect(p).toMatchObject({ tier: 'exact', auto: true, target: 'b' });
  });

  it('名字 = 他人别名 → 自动并入别名所有者', () => {
    const [p] = findDuplicatePairs([P('a', '易萌', { refs: 5 }), P('b', '一濛', { aliases: ['易萌', '赵一萌'] })]);
    expect(p).toMatchObject({ tier: 'exact', auto: true, target: 'b', source: 'a' });
    expect(p.evidence.via).toBe('alias');
  });

  it('全名+称谓 → 自动并入全名', () => {
    const [p] = findDuplicatePairs([P('a', '田一总'), P('b', '田一')]);
    expect(p).toMatchObject({ tier: 'honorific', auto: true, target: 'b', source: 'a' });
  });

  it('同音 / 名+称谓 → 仅候选', () => {
    const m = byPair(findDuplicatePairs([P('a', '陈月斌'), P('b', '陈跃斌'), P('c', '一帆总'), P('d', '王一帆')]));
    expect(m['a+b']).toMatchObject({ tier: 'pinyin', auto: false });
    expect(m['c+d']).toMatchObject({ tier: 'given', auto: false });
  });

  it('同场都是发言人 → 不自动（很可能是两个人）', () => {
    const [p] = findDuplicatePairs([P('a', '王林', { speakerMeetings: ['m1'] }), P('b', '王林', { speakerMeetings: ['m1', 'm2'] })]);
    expect(p.auto).toBe(false);
    expect(p.evidence.coPresent).toEqual(['m1']);
  });

  it('不同工作区、占位、角色、已判不同 → 不配对', () => {
    expect(findDuplicatePairs([P('a', '王林'), P('b', '王林', { workspaceId: 'ws2' })])).toEqual([]);
    expect(findDuplicatePairs([P('a', '说话人1', { personKind: null }), P('b', '说话人1', { personKind: null })])).toEqual([]);
    expect(findDuplicatePairs([P('a', '主持人', { personKind: 'role' }), P('b', '主持人', { personKind: 'role' })])).toEqual([]);
    expect(findDuplicatePairs([P('a', '王林'), P('b', '王林')], { notSame: new Set(['a+b']) })).toEqual([]);
  });

  it('带注释 / 多占位的行不自动合并', () => {
    const m = byPair(findDuplicatePairs([
      P('a', '宁波银行/招商银行/平安银行', { personKind: null }), P('b', '宁波银行', { personKind: null }),
      P('c', '说话人6、@Damon、说话人3', { personKind: null }), P('d', '一濛', { aliases: ['Damon'] }),
      P('e', '易萌、说话人2', { personKind: null }), P('f', '赵一濛', { aliases: ['易萌'] }),
      P('g', '浩哥'), P('h', '浩'),
    ]));
    expect(m['a+b']?.auto ?? false).toBe(false);
    expect(m['c+d']?.auto ?? false).toBe(false);
    expect(m['e+f']).toMatchObject({ auto: true, target: 'f' });
    expect(m['g+h']?.auto ?? false).toBe(false);
  });

  it('二字不同名（王林/王波）不配对', () => {
    expect(findDuplicatePairs([P('a', '王林'), P('b', '王波')])).toEqual([]);
  });
});
