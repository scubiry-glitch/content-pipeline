import { describe, it, expect } from 'vitest';
import { buildMatchIndex, callSignKeyOf, matchPerson, type MatcherMember } from '../../../src/modules/meeting-notes/runs/personMatcher.js';

const m = (id: string, canonicalName: string, aliases: string[] = [], personKind: string | null = 'person'): MatcherMember =>
  ({ id, canonicalName, aliases, personKind });

describe('matchPerson 分层', () => {
  const members = [
    m('p-zw', '张伟', ['张总监']),
    m('p-wyf', '王一帆', ['王一凡']),
    m('p-wl', '王林'),
    m('p-ty', '田一'),
    m('p-cym', '陈一鸣'),
    m('p-wli', '王黎'),
    m('p-cyb', '陈月斌'),
    m('p-ken', 'Ken Jinkun Xiao'),
    m('p-topic', '王总监会', [], 'topic'),
  ];
  const idx = buildMatchIndex(members);

  it('L1 精确 / 别名 / NFKC / 大小写', () => {
    expect(matchPerson(idx, '张伟')).toMatchObject({ personId: 'p-zw', tier: 'exact' });
    expect(matchPerson(idx, '张总监')).toMatchObject({ personId: 'p-zw', tier: 'exact' });
    expect(matchPerson(idx, '王 林')).toMatchObject({ personId: 'p-wl', tier: 'exact' });
    expect(matchPerson(idx, 'ken jinkun xiao')).toMatchObject({ personId: 'p-ken', tier: 'exact' });
  });

  it('L2 全名+称谓 → 自动绑定', () => {
    expect(matchPerson(idx, '田一总')).toMatchObject({ personId: 'p-ty', tier: 'honorific' });
    expect(matchPerson(idx, '陈一鸣会长')).toMatchObject({ personId: 'p-cym', tier: 'honorific' });
  });

  it('L2 仅姓（王总）：工作区多个王 → 不绑，给候选', () => {
    const r = matchPerson(idx, '王总');
    expect(r.personId).toBeNull();
    expect(r.candidates.map((c) => c.id).sort()).toEqual(['p-wl', 'p-wli', 'p-wyf']);
  });

  it('L2 仅姓：本场参会人里唯一的王 → 绑定', () => {
    const r = matchPerson(idx, '王总', { attendeeIds: new Set(['p-wl', 'p-zw']) });
    expect(r).toMatchObject({ personId: 'p-wl', tier: 'honorific' });
  });

  it('L2 名+称谓（一帆总）：唯一 → 只在参会人内自动绑定', () => {
    expect(matchPerson(idx, '一帆总').personId).toBeNull();
    expect(matchPerson(idx, '一帆总').candidates[0].id).toBe('p-wyf');
    expect(matchPerson(idx, '一帆总', { attendeeIds: new Set(['p-wyf']) })).toMatchObject({ personId: 'p-wyf', tier: 'given' });
  });

  it('L3 同音：三字名工作区唯一 → 绑定；二字名需参会人', () => {
    expect(matchPerson(idx, '陈跃斌')).toMatchObject({ personId: 'p-cyb', tier: 'pinyin' });
    const r = matchPerson(idx, '王丽');
    expect(r.personId).toBeNull();
    expect(r.candidates[0]).toMatchObject({ id: 'p-wli', tier: 'pinyin' });
    expect(matchPerson(idx, '王丽', { attendeeIds: new Set(['p-wli']) })).toMatchObject({ personId: 'p-wli', tier: 'pinyin' });
  });

  it('L4 近音/字形只给候选，永不自动', () => {
    // 陈二鸣 与 陈一鸣：同姓、三字、编辑距离 1、不同音 → 只当候选
    const r2 = matchPerson(idx, '陈二鸣', { attendeeIds: new Set(['p-cym']) });
    expect(r2.personId).toBeNull();
    expect(r2.candidates[0]).toMatchObject({ id: 'p-cym', tier: 'fuzzy' });
  });

  it('不同人不误绑：王波 ≠ 王林', () => {
    const r = matchPerson(idx, '王波', { attendeeIds: new Set(['p-wl']) });
    expect(r.personId).toBeNull();
  });

  it('非人物 kind 不进模糊候选', () => {
    const r = matchPerson(idx, '王总监');
    expect(r.candidates.map((c) => c.id)).not.toContain('p-topic');
  });
});

describe('歧义与特殊表达', () => {
  it('同一别名被两人共用 → ambiguous，不绑定；参会人可消歧', () => {
    const idx = buildMatchIndex([m('a', '赵一萌', ['赵总']), m('b', '赵华', ['赵总'])]);
    const r = matchPerson(idx, '赵总');
    expect(r.personId).toBeNull();
    expect(r.tier).toBe('ambiguous');
    expect(r.candidates.map((c) => c.id).sort()).toEqual(['a', 'b']);
    expect(matchPerson(idx, '赵总', { attendeeIds: new Set(['b']) })).toMatchObject({ personId: 'b', tier: 'exact' });
  });

  it('本场绑定优先（说话人2 → 某人）', () => {
    const idx = buildMatchIndex([m('a', '赵一萌')]);
    expect(matchPerson(idx, '说话人2', { meetingBindings: new Map([['说话人2', 'a']]) })).toMatchObject({ personId: 'a', tier: 'meeting_binding' });
    expect(matchPerson(idx, '说话人3')).toMatchObject({ personId: null, tier: 'placeholder' });
  });

  it('复合名 → compound，不绑定', () => {
    const idx = buildMatchIndex([m('a', '王瑞'), m('b', '刘静')]);
    const r = matchPerson(idx, '王瑞、刘静');
    expect(r).toMatchObject({ personId: null, tier: 'compound' });
    expect(r.candidates.map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('名字/角色 → 取名字匹配', () => {
    const idx = buildMatchIndex([m('a', '孙鹏')]);
    expect(matchPerson(idx, '孙鹏/产品负责人')).toMatchObject({ personId: 'a', tier: 'exact' });
  });

  it('忽略名单命中 → ignored', () => {
    const idx = buildMatchIndex([m('a', '张伟')]);
    expect(matchPerson(idx, '主持人', { ignored: new Set(['主持人']) })).toMatchObject({ personId: null, tier: 'ignored' });
  });

  it('被驳回的候选不再出现', () => {
    const idx = buildMatchIndex([m('a', '王黎')]);
    const r = matchPerson(idx, '王丽', { rejected: new Set(['a']) });
    expect(r.candidates).toEqual([]);
  });
});

describe('整串精确优先', () => {
  it('描述性标签与已有条目整串相同 → 命中（不被拆分）', () => {
    const idx = buildMatchIndex([m('r', '新加入的业务战略负责人/高管', [], 'role'), m('s', '说话人1 → 业务线总负责人', [], 'placeholder')]);
    expect(matchPerson(idx, '新加入的业务战略负责人/高管（被称为梅梅老师）')).toMatchObject({ personId: 'r', tier: 'exact' });
    expect(matchPerson(idx, '说话人1 → 业务线总负责人')).toMatchObject({ personId: 's', tier: 'exact' });
  });
  it('裸占位即使有同名条目也不跨会议命中', () => {
    const idx = buildMatchIndex([m('x', '说话人1', [], 'placeholder'), m('y', '未具名发言者', [], 'placeholder')]);
    expect(matchPerson(idx, '说话人1')).toMatchObject({ personId: null, tier: 'placeholder' });
    expect(matchPerson(idx, '未具名发言者')).toMatchObject({ personId: null, tier: 'placeholder' });
  });
});

describe('扩展召回（留一别名评估暴露的漏召回）', () => {
  it('中英混写：孙正刚Marc → 孙正刚', () => {
    const idx = buildMatchIndex([m('a', '孙正刚')]);
    expect(matchPerson(idx, '孙正刚Marc')).toMatchObject({ personId: 'a' });
  });
  it('成员名带机构后缀：陈建刚 → 陈建刚-大成律所', () => {
    const idx = buildMatchIndex([m('a', '陈建刚-大成律所')]);
    expect(matchPerson(idx, '陈建刚')).toMatchObject({ personId: 'a', tier: 'exact' });
  });
  it('名+称谓同音：一蒙总 → 一濛（参会人内）', () => {
    const idx = buildMatchIndex([m('a', '一濛'), m('b', '一毛')]);
    expect(matchPerson(idx, '一蒙总', { attendeeIds: new Set(['a', 'b']) })).toMatchObject({ personId: 'a', tier: 'pinyin' });
  });
  it('多一个字（ASR 插入）：王黄志超 → 王志超 仅候选', () => {
    const idx = buildMatchIndex([m('a', '王志超')]);
    const r = matchPerson(idx, '王黄志超');
    expect(r.personId).toBeNull();
    expect(r.candidates[0]).toMatchObject({ id: 'a', tier: 'fuzzy' });
  });
  it('英文顺序拼音：Ken Jinkun Xiao ↔ 肖锦琨', () => {
    const idx = buildMatchIndex([m('a', '肖锦琨'), m('b', '肖华')]);
    expect(matchPerson(idx, 'Ken Jinkun Xiao').candidates[0]).toMatchObject({ id: 'a', tier: 'pinyin' });
    expect(matchPerson(idx, 'Ken Jinkun Xiao', { attendeeIds: new Set(['a']) })).toMatchObject({ personId: 'a', tier: 'pinyin' });
    const idx2 = buildMatchIndex([m('c', 'Ken Jinkun Xiao')]);
    expect(matchPerson(idx2, '肖锦琨').candidates[0]).toMatchObject({ id: 'c', tier: 'pinyin' });
  });
  it('只记了名的人被叫全名：张一萌 → 一濛（同音只给候选；字面相同且参会才绑定）', () => {
    const idx = buildMatchIndex([m('a', '一濛')]);
    expect(matchPerson(idx, '张一萌').candidates[0]).toMatchObject({ id: 'a', tier: 'given' });
    expect(matchPerson(idx, '张一萌', { attendeeIds: new Set(['a']) }).personId).toBeNull();
    const idx2 = buildMatchIndex([m('b', '一萌')]);
    expect(matchPerson(idx2, '张一萌', { attendeeIds: new Set(['b']) })).toMatchObject({ personId: 'b', tier: 'given' });
  });
  it('派生名不压过标准名；来自占位复合行的不派生', () => {
    const idx = buildMatchIndex([m('a', '一濛', ['易萌']), m('j', '易萌、说话人2', [], null), m('d', '说话人3、Damon', [], null), m('e', 'Damon')]);
    expect(matchPerson(idx, '易萌')).toMatchObject({ personId: 'a' });
    expect(matchPerson(idx, 'Damon')).toMatchObject({ personId: 'e' });
  });
  it('单字母后缀不当中英混写：投资人A ≠ 投资人', () => {
    const idx = buildMatchIndex([m('r', '投资人', [], 'role')]);
    expect(matchPerson(idx, '投资人A').personId).toBeNull();
  });
});

describe('称呼记录（人工确认过的「胡总 → 某人」）', () => {
  const cs = (id: string, canonicalName: string, unit: string): MatcherMember =>
    ({ id, canonicalName, aliases: [], personKind: 'person', callSigns: [{ label: '胡总', unit }] });
  const idx = buildMatchIndex([cs('p-hs', '胡胜', '零售部'), cs('p-hn', '胡宁', '南京分行'), m('p-lj', '刘静')]);
  const both = new Set(['p-hs', 'p-hn']);

  it('只有称呼记录、不是本场参会人 → 不自动绑定，但排在候选最前', () => {
    const r = matchPerson(idx, '胡总');
    expect(r.personId).toBeNull();
    expect(r.candidates.map((c) => c.id).sort()).toEqual(['p-hn', 'p-hs']);
    expect(r.candidates.every((c) => c.tier === 'call_sign')).toBe(true);
  });

  it('两个同称呼的参会人，稿里只提到其中一个的单位 → 绑定该人', () => {
    const r = matchPerson(idx, '胡总', { attendeeIds: both, unitsInDoc: new Set(['零售部', '公司部']) });
    expect(r).toMatchObject({ personId: 'p-hs', tier: 'call_sign' });
  });

  it('两个单位都提到，或不知道稿里提到哪些单位 → 不绑', () => {
    const units = new Set(['零售部', '南京分行']);
    expect(matchPerson(idx, '胡总', { attendeeIds: both, unitsInDoc: units }).personId).toBeNull();
    expect(matchPerson(idx, '胡总', { attendeeIds: both }).personId).toBeNull();
    expect(matchPerson(idx, '胡总', { attendeeIds: both, unitsInDoc: new Set() }).personId).toBeNull();
  });

  it('不越过精确匹配，也不把全名 + 称谓当成称呼记录', () => {
    expect(matchPerson(idx, '胡胜')).toMatchObject({ personId: 'p-hs', tier: 'exact' });
    expect(callSignKeyOf('胡胜总')).toBeNull();
    expect(callSignKeyOf('说话人3')).toBeNull();
    expect(callSignKeyOf('胡 总')).toBe('胡总');
    expect(callSignKeyOf('一帆总')).toBe('一帆总');
  });

  it('被人工驳回过的候选人不再出现', () => {
    const r = matchPerson(idx, '胡总', { rejected: new Set(['p-hs']) });
    expect(r.candidates.map((c) => c.id)).toEqual(['p-hn']);
  });
});
