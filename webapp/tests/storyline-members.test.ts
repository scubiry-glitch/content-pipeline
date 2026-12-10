import { describe, expect, it } from 'vitest';
import { cleanMemberTitle, isFutureDate, isSimilarQuestion, isSimilarSignal, mergeNote, tidyStorylineMembers } from '../src/apps/knowledge/storylineMembers';
import type { StorylineMemberItem } from '../src/apps/knowledge/storylinesModel';

const question = (id: string, title: string, at: string | null, extra: Partial<StorylineMemberItem> = {}): StorylineMemberItem => ({
  kind: 'meeting_question',
  id,
  title,
  at,
  ...extra,
});

const TODAY = '2026-12-10';

describe('成员标题清洗', () => {
  it('去掉结尾的文件名编号，前面的标题和作者原样保留', () => {
    expect(cleanMemberTitle('论房地产经纪机构的风险防范 廖俊平---75c3bc77-9047-4031-b735-9af78441b434')).toBe(
      '论房地产经纪机构的风险防范 廖俊平',
    );
    expect(cleanMemberTitle('开创中国房地产经纪代理行业的新纪元-廖俊平---8ca269f6-e045-46b1-9d4a-6a3f2b7c1d20')).toBe(
      '开创中国房地产经纪代理行业的新纪元-廖俊平',
    );
    expect(cleanMemberTitle('季度汇报_3f2a9c11-5b6d-4e7f-8a9b-0c1d2e3f4a5b')).toBe('季度汇报');
  });

  it('没有编号杂质的标题不改：中间的连接符、末尾的版本号都保留', () => {
    expect(cleanMemberTitle('js housing safety research credit policy')).toBe('js housing safety research credit policy');
    expect(cleanMemberTitle('bp 产品与客户章节 v9')).toBe('bp 产品与客户章节 v9');
    expect(cleanMemberTitle('租赁平台安全能力：确定性溢价与责任敞口的边界——成都样本评析')).toBe(
      '租赁平台安全能力：确定性溢价与责任敞口的边界——成都样本评析',
    );
  });
});

describe('未来日期', () => {
  it('晚于今天的日期按待补日期处理，今天和更早的日期保留', () => {
    expect(isFutureDate('2027-01-01T00:00:00.000Z', TODAY)).toBe(true);
    expect(isFutureDate('2026-12-10T16:30:00.000Z', TODAY)).toBe(false);
    expect(isFutureDate('2024-12-22T00:00:00.000Z', TODAY)).toBe(false);
    expect(isFutureDate(null, TODAY)).toBe(false);
    expect(isFutureDate(undefined, TODAY)).toBe(false);
  });

  it('整理后这类成员没有日期，并带上标记说明原因', () => {
    const [kept] = tidyStorylineMembers([question('q1', '问题一', '2027-01-01T00:00:00.000Z')], { today: TODAY });
    expect(kept.at).toBeNull();
    expect(kept.dateFlag).toBe('future');
  });
});

describe('完全重复的成员只显示一次', () => {
  it('同一条故事线里类型、标题、日期都相同的只留第一条，并记下合并了几条', () => {
    const doc = (id: string) => ({ kind: 'document' as const, id, title: '新居住产业基金领导汇报材料', at: '2026-03-02T00:00:00.000Z' });
    const out = tidyStorylineMembers([doc('d1'), doc('d2'), doc('d3')], { today: TODAY });
    expect(out.map((m) => m.id)).toEqual(['d1']);
    expect(out[0].merged).toEqual({ duplicates: 2, similar: 0, variants: [], foldedKeys: ['document:d2', 'document:d3'] });
  });

  it('标题里的文件名编号不影响判断；日期不同或类型不同的不算重复', () => {
    const out = tidyStorylineMembers(
      [
        { kind: 'document', id: 'd1', title: '汇报材料', at: '2026-03-02T00:00:00.000Z' },
        { kind: 'document', id: 'd2', title: '汇报材料---75c3bc77-9047-4031-b735-9af78441b434', at: '2026-03-02T00:00:00.000Z' },
        { kind: 'document', id: 'd3', title: '汇报材料', at: '2026-03-03T00:00:00.000Z' },
        { kind: 'discussion', id: 'g1', title: '汇报材料', at: '2026-03-02T00:00:00.000Z' },
      ],
      { today: TODAY },
    );
    expect(out.map((m) => m.id)).toEqual(['d1', 'd3', 'g1']);
    expect(out[0].merged?.duplicates).toBe(1);
  });

  it('重复成员里有置顶的那条时，保留置顶的', () => {
    const out = tidyStorylineMembers(
      [
        question('q1', '同一个问题', '2026-03-02T00:00:00.000Z'),
        question('q2', '同一个问题', '2026-03-02T00:00:00.000Z', { pinned: true }),
      ],
      { today: TODAY },
    );
    expect(out.map((m) => m.id)).toEqual(['q2']);
    expect(out[0].merged?.duplicates).toBe(1);
  });
});

describe('同一天的相似问法合并显示', () => {
  it('同一意思的不同问法判定为相似', () => {
    expect(isSimilarQuestion('如何把贝壳全案整装模式放到政府较大趋势框架下', '贝壳的全案整装模式如何放入政府较大趋势框架下')).toBe(true);
    expect(isSimilarQuestion('资金给付走招投标还是战略合作报备？', '资金给付走招投标还是战略合作报备')).toBe(true);
  });

  it('改写幅度大的问法宁可漏合：和「只差一个关键动词」的两个问题用字面规则分不开', () => {
    // 这一对实际是同一个意思，但它和下面「设计 / 评估」那一对的字面差别一样大，规则无法区分，只能不合并
    expect(isSimilarQuestion('如何将装修贷款的定价与成本、装修金额建立明确的比例关系', '装修贷款的定价策略如何与成本、装修金额建立比例关系？')).toBe(
      false,
    );
  });

  it('只差一个关键动词的两个问题不算相似，不同日期的也不在同一组里比较', () => {
    expect(isSimilarQuestion('如何设计装修贷款的定价策略', '如何评估装修贷款的定价策略')).toBe(false);
    expect(isSimilarQuestion('南京保租房项目的租金定价如何确定', '南京保租房项目的租金定价是否合理')).toBe(false);
    expect(isSimilarQuestion('装修贷款定价策略如何设计', '装修贷款定价策略如何评估')).toBe(false);
    // 太短的标题字太少，字面比较不可靠，不合并
    expect(isSimilarQuestion('美租是否进入南京', '美租如何进入南京')).toBe(false);
  });

  it('同一条故事线、同一天的相似问法只留第一条，其余作为变体挂在它下面', () => {
    const day = '2026-04-26T00:00:00.000Z';
    const out = tidyStorylineMembers(
      [
        question('q1', '如何把贝壳全案整装模式放到政府较大趋势框架下', day),
        question('q2', '贝壳的全案整装模式如何放入政府较大趋势框架下', day),
        question('q3', '如何把贝壳的全案整装模式放进政府较大的趋势框架', day),
        question('q4', '住建和贝壳在合作模式中各自承担什么', day),
        // 同样的问法出现在另一天：是另一次会议记录，保留
        question('q5', '贝壳的全案整装模式如何放入政府较大趋势框架下', '2026-05-06T00:00:00.000Z'),
      ],
      { today: TODAY },
    );
    expect(out.map((m) => m.id)).toEqual(['q1', 'q4', 'q5']);
    expect(out[0].merged).toEqual({
      duplicates: 0,
      similar: 2,
      variants: ['贝壳的全案整装模式如何放入政府较大趋势框架下', '如何把贝壳的全案整装模式放进政府较大的趋势框架'],
      foldedKeys: ['meeting_question:q2', 'meeting_question:q3'],
    });
  });

  it('文档不参与相似合并；没有日期的成员不参与相似合并', () => {
    const day = '2026-04-26T00:00:00.000Z';
    const out = tidyStorylineMembers(
      [
        { kind: 'document', id: 'd1', title: '全案整装模式与政府趋势框架', at: day },
        { kind: 'document', id: 'd2', title: '全案整装模式与政府的趋势框架', at: day },
        question('q1', '如何把贝壳全案整装模式放到政府较大趋势框架下', null),
        question('q2', '贝壳的全案整装模式如何放入政府较大趋势框架下', null),
      ],
      { today: TODAY },
    );
    expect(out.map((m) => m.id)).toEqual(['d1', 'd2', 'q1', 'q2']);
  });
});

describe('整理不改动原始数据', () => {
  it('返回新对象，输入的成员对象和数组不被修改，顺序按原成员首次出现的顺序', () => {
    const day = '2026-04-26T00:00:00.000Z';
    const input = [
      question('q2', '贝壳的全案整装模式如何放入政府较大趋势框架下', day, { scopeNames: ['美租'] }),
      question('q1', '如何把贝壳全案整装模式放到政府较大趋势框架下', day),
      { kind: 'document', id: 'd1', title: '汇报材料---75c3bc77-9047-4031-b735-9af78441b434', at: day },
    ];
    const snapshot = JSON.stringify(input);
    const out = tidyStorylineMembers(input, { today: TODAY });
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(input[0].merged).toBeUndefined();
    expect(out[0].id).toBe('q2');
    expect(out[0].merged?.similar).toBe(1);
    expect(out[0].scopeNames).toEqual(['美租']);
    expect(out[1].title).toBe('汇报材料');
    expect(out[1]).not.toBe(input[2]);
  });
});

const signal = (id: string, signalType: string, title: string, at: string | null): StorylineMemberItem => ({
  kind: 'meeting_signal',
  id,
  signalType,
  title,
  at,
});

describe('会议信号折叠（同一场会导入多份文件、各抽一遍）', () => {
  it('isSimilarSignal：同一件事的两种记法算相似，意思不同的不算，短句不比', () => {
    // 真实数据里的配对
    expect(isSimilarSignal('团队下下周去贵州与省厅沟通标准推进事宜', '下下周去贵州，与省厅再沟通建标准推进事宜')).toBe(true);
    expect(
      isSimilarSignal(
        '注册子公司，名字定为贵州新居区，先用母公司签约，子公司同步注册',
        '与新主体子公司签约上线，母公司可先用，子公司同步注册，子公司名为贵州新浦区',
      ),
    ).toBe(true);
    expect(
      isSimilarSignal(
        '贝壳把流动的旅游流量变成长期旅居客，聚焦15天以上中长期异地居住场景',
        '贝壳旅居不做间夜/日租房，聚焦15天以上的中长期旅居住宿供给',
      ),
    ).toBe(false);
    expect(isSimilarSignal('上线', '上线吧')).toBe(false);
  });

  it('同一天、决议与承诺相似时折成一条，决议作代表并注明含承诺；不同天、不同类不折', () => {
    const day = '2026-07-23T00:00:00.000Z';
    const input = [
      signal('c1', 'commitment', '李月然与贵州日报沟通，启动两个备选项目的成本收益核算工作', day),
      signal('d1', 'decision', '可与贵州日报沟通，启动两个备选项目的成本收益核算，如有需要赴贵阳支持谈判', day),
      signal('d2', 'decision', '可与贵州日报沟通，启动两个备选项目的成本收益核算，如有需要赴贵阳支持谈判', '2026-07-30T00:00:00.000Z'),
      signal('a1', 'assumption', '李月然与贵州日报沟通，启动两个备选项目的成本收益核算工作', day),
    ];
    const out = tidyStorylineMembers(input, { today: '2026-12-10' });
    expect(out.map((m) => m.id)).toEqual(['d1', 'd2', 'a1']);
    expect(out[0].merged).toMatchObject({ duplicates: 0, similar: 1, foldedKeys: ['meeting_signal:c1'], alsoTypes: ['commitment'] });
    expect(mergeNote(out[0])).toBe('另有 1 条相似记录（含承诺）');
    expect(out[1].merged).toBeUndefined();
  });

  it('mergeNote：问题叫相似问法，没有折叠时为空', () => {
    expect(mergeNote({ kind: 'meeting_question', merged: { duplicates: 2, similar: 1, variants: [] } })).toBe('已折叠 2 条重复、另有 1 种相似问法');
    expect(mergeNote({ kind: 'document' })).toBe('');
  });
});
