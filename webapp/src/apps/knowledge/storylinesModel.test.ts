import { describe, expect, it } from 'vitest';
import type { StorylineMemberItem } from './storylinesModel';
import {
  buildStorylineIndex,
  mergeMemberDates,
  parseObjectiveLabel,
  indexGroupOf,
  mergeSynthesisAnalysis,
} from './storylinesModel';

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

  it('用 richDetail 的责任人补齐 detail 成员缺失的 ownerName，不覆盖已有的', () => {
    const merged = mergeMemberDates(
      [
        { kind: 'meeting_question', id: 'q-1', title: '丙', ownerName: '张三' },
        { kind: 'meeting_question', id: 'q-2', title: '丁' },
      ],
      [
        { kind: 'meeting_question', id: 'q-1', ownerName: '李四' },
        { kind: 'meeting_question', id: 'q-2', ownerName: '李四' },
      ],
    );
    expect(merged[0].ownerName).toBe('张三');
    expect(merged[1].ownerName).toBe('李四');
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

  it('用 richDetail 的会议分组补齐 detail 成员（线泳道「会议分组」维度依赖它）', () => {
    const merged = mergeMemberDates(
      [{ kind: 'meeting_question', id: 'q-1', at: '2026-07-01' }] as StorylineMemberItem[],
      [{ kind: 'meeting_question', id: 'q-1', at: '2026-07-01', scopeIds: ['s1', 's2'], scopeNames: ['贵阳旅居', '政府'], scopeKinds: ['project', 'client'] }],
    );
    expect(merged[0].scopeNames).toEqual(['贵阳旅居', '政府']);
    expect(merged[0].scopeKinds).toEqual(['project', 'client']);
    expect(merged[0].scopeIds).toEqual(['s1', 's2']);
  });

  it('只补分组、rich 无日期时也生效；不覆盖 detail 已有的分组', () => {
    const merged = mergeMemberDates(
      [
        { kind: 'meeting_question', id: 'q-1', at: null },
        { kind: 'meeting_question', id: 'q-2', at: null, scopeIds: ['own'], scopeNames: ['自有'], scopeKinds: ['client' as const] },
      ],
      [
        { kind: 'meeting_question', id: 'q-1', at: null, scopeIds: ['s1'], scopeNames: ['贵阳旅居'], scopeKinds: ['project'] },
        { kind: 'meeting_question', id: 'q-2', at: null, scopeIds: ['s1'], scopeNames: ['贵阳旅居'], scopeKinds: ['project'] },
      ],
    );
    expect(merged[0].scopeNames).toEqual(['贵阳旅居']);
    expect(merged[0].at).toBeNull();
    expect(merged[1].scopeNames).toEqual(['自有']);
  });

  it('补齐会议问题的分类和状态，不覆盖已有值', () => {
    const merged = mergeMemberDates(
      [
        { kind: 'meeting_question', id: 'q-1', at: null },
        { kind: 'meeting_question', id: 'q-2', at: null, questionStatus: 'resolved' },
      ] as StorylineMemberItem[],
      [
        { kind: 'meeting_question', id: 'q-1', at: null, questionCategory: 'strategic', questionStatus: 'open' },
        { kind: 'meeting_question', id: 'q-2', at: null, questionCategory: 'governance', questionStatus: 'open' },
      ],
    );
    expect([merged[0].questionCategory, merged[0].questionStatus]).toEqual(['strategic', 'open']);
    expect([merged[1].questionCategory, merged[1].questionStatus]).toEqual(['governance', 'resolved']);
  });

  it('补齐会议信号的子类型（轻量列表不带），不覆盖已有值', () => {
    const merged = mergeMemberDates(
      [
        { kind: 'meeting_signal', id: 's-1', at: null },
        { kind: 'meeting_signal', id: 's-2', at: null, signalType: 'tension' },
      ],
      [
        { kind: 'meeting_signal', id: 's-1', at: null, signalType: 'decision' },
        { kind: 'meeting_signal', id: 's-2', at: null, signalType: 'judgment' },
      ],
    );
    expect(merged.map((m) => m.signalType)).toEqual(['decision', 'tension']);
  });
});

describe('parseObjectiveLabel', () => {
  it('解析 O 前缀与总览前缀', () => {
    expect(parseObjectiveLabel('O1 房+人 · KR1 南京保租房')).toBe('O1 房+人');
    expect(parseObjectiveLabel('O2 金融 · 结构设计与风控合规')).toBe('O2 金融');
    expect(parseObjectiveLabel('总览·关键节点')).toBe('总览');
  });

  it('普通线名与无间隔号线名返回 null', () => {
    expect(parseObjectiveLabel('美租')).toBeNull();
    expect(parseObjectiveLabel('装修贷金融+信托')).toBeNull();
    expect(parseObjectiveLabel('合作 · 非目标前缀')).toBeNull();
  });
});

describe('buildStorylineIndex', () => {
  const cards = [
    { key: 'k1', label: '美租', subjectNames: ['贝壳租房'], memberCount: 400, status: 'active' },
    { key: 'k2', label: '装修贷金融+信托', subjectNames: ['贝壳租房'], memberCount: 189, status: 'stable' },
    { key: 'k3', label: '总览·关键节点', subjectNames: ['公共事务'], memberCount: 91, status: 'stable' },
    { key: 'k4', label: 'O1 房+人 · KR1 南京保租房', subjectNames: ['公共事务'], memberCount: 123, status: 'stable' },
    { key: 'k5', label: 'O3 数据 · KR1 政研通', subjectNames: ['公共事务'], memberCount: 36, status: 'active' },
    { key: 'k6', label: 'O1 房+人 · KR5 成都（成华区）', subjectNames: ['公共事务'], memberCount: 17, status: 'stable' },
  ];

  it('按主体分组且主体按证据总量降序', () => {
    const groups = buildStorylineIndex(cards);
    expect(groups.map((g) => g.subject)).toEqual(['贝壳租房', '公共事务']);
    expect(groups[0].total).toBe(589);
    expect(groups[1].total).toBe(267);
  });

  it('目标前缀线归入 O 组，总览组置顶、O 组按序、组内按证据数降序', () => {
    const g = buildStorylineIndex(cards)[1];
    expect(g.objectiveGroups.map((o) => o.label)).toEqual(['总览', 'O1 房+人', 'O3 数据']);
    expect(g.objectiveGroups[1].entries.map((e) => e.key)).toEqual(['k4', 'k6']);
    expect(g.directEntries).toEqual([]);
  });

  it('无目标前缀的线进 directEntries 且按证据数降序', () => {
    const g = buildStorylineIndex(cards)[0];
    expect(g.objectiveGroups).toEqual([]);
    expect(g.directEntries.map((e) => e.key)).toEqual(['k1', 'k2']);
  });

  it('有看板二级目录（conceptGroup）时按它分组，含「总览」的组置顶，其余按证据量降序', () => {
    const g = buildStorylineIndex([
      { key: 'a', label: '消费贷·卡易贷分层经营', subjectNames: ['零售信贷部'], memberCount: 6, status: 'stable', conceptGroup: '消费贷' },
      { key: 'b', label: '消费贷·私募项目', subjectNames: ['零售信贷部'], memberCount: 4, status: 'stable', conceptGroup: '消费贷' },
      { key: 'c', label: '场景工作·宠物场景', subjectNames: ['零售信贷部'], memberCount: 29, status: 'stable', conceptGroup: '场景工作' },
      { key: 'd', label: '总览·关键节点', subjectNames: ['零售信贷部'], memberCount: 1, status: 'stable', conceptGroup: '江苏银行·会议与战略总览' },
      { key: 'e', label: '同业银行对标研究', subjectNames: ['零售信贷部'], memberCount: 77, status: 'active', conceptGroup: null },
    ])[0];
    expect(g.objectiveGroups.map((o) => o.label)).toEqual(['江苏银行·会议与战略总览', '场景工作', '消费贷']);
    expect(g.objectiveGroups[2].entries.map((e) => e.key)).toEqual(['a', 'b']);
    expect(g.directEntries.map((e) => e.key)).toEqual(['e']);
  });

  it('二级目录与线名或主体同名时不分组', () => {
    expect(indexGroupOf({ label: '美租', subjectNames: ['贝壳租房'], conceptGroup: '美租' })).toBeNull();
    expect(indexGroupOf({ label: '数智化', subjectNames: ['梁斌'], conceptGroup: '梁斌' })).toBeNull();
    expect(indexGroupOf({ label: 'O1 房+人 · KR1 南京保租房', subjectNames: ['公共事务'], conceptGroup: null })).toBe('O1 房+人');
  });

  it('无主体的线归入「未归属」', () => {
    const groups = buildStorylineIndex([{ key: 'k7', label: '孤线', subjectNames: [], memberCount: 3, status: 'new' }]);
    expect(groups[0].subject).toBe('未归属');
  });
});

describe('mergeSynthesisAnalysis（线级 AI 综述 × 成员级聚合合并）', () => {
  const analyses = [
    { tensions: ['口径张力'], consensus: ['市场分层'], divergence: ['口径差异'], claims: [{ claim: '出租率 96%', status: '已核证' }], fiveW2H: { what: '市场研究' } },
    { tensions: ['口径张力', '补贴退坡'], consensus: ['运营差异'], divergence: [], claims: [{ claim: '出租率 96%', status: '已核证' }, { claim: '租金 7 折', status: '待核' }] },
  ];

  it('无综述时原样聚合成员级分析（张力去重）', () => {
    const m = mergeSynthesisAnalysis(null, analyses);
    expect(m.tensions).toEqual(['口径张力', '补贴退坡']);
    expect(m.consensus).toEqual(['市场分层', '运营差异']);
    expect(m.divergence).toEqual(['口径差异']);
    // 成员级 claims 保持原样不去重（沿用原面板行为）
    expect(m.claims).toHaveLength(3);
    expect(m.fiveW2H).toEqual({ what: '市场研究' });
  });

  it('有综述时：综述结论进共识首部、divergences 只归分歧列、claims 综述优先去重、5W2H 综述优先', () => {
    const synthesis = {
      judgment: '市场分层明显，盈利性待验证。',
      conclusions: ['综述结论 A'],
      keyFacts: ['事实 1'],
      fiveW2H: { who: '贝壳', what: '保租房运营' },
      factCheck: { claims: [{ claim: '出租率 96%', status: '已核证' }, { claim: '改造投入回收期 5 年', status: 'pending' }] },
      consensus: { agreements: ['综述共识 1'], divergences: ['综述分歧 1'] },
      source: 'model_and_precomputed',
    };
    const m = mergeSynthesisAnalysis(synthesis, analyses);
    expect(m.consensus[0]).toBe('综述结论 A');
    expect(m.consensus).toContain('综述共识 1');
    expect(m.divergence).toContain('综述分歧 1');
    // divergences 不重复进张力区
    expect(m.tensions).toEqual(['口径张力', '补贴退坡']);
    // claims：综述在前、综述内部去重、成员级重复被去掉
    expect(m.claims[0]).toEqual({ claim: '出租率 96%', status: '已核证' });
    expect(m.claims.map((c) => c.claim)).toEqual(['出租率 96%', '改造投入回收期 5 年', '租金 7 折']);
    expect(m.fiveW2H).toEqual({ who: '贝壳', what: '保租房运营' });
  });

  it('综述 5W2H 为空时回退成员级；综述 claims 空时成员级全保留', () => {
    const synthesis = {
      judgment: '判断',
      conclusions: [],
      keyFacts: [],
      fiveW2H: {},
      factCheck: { claims: [] },
      consensus: { agreements: [], divergences: [] },
      source: 'precomputed_fallback',
    };
    const m = mergeSynthesisAnalysis(synthesis, analyses);
    expect(m.fiveW2H).toEqual({ what: '市场研究' });
    expect(m.claims).toHaveLength(2);
    expect(m.consensus).toEqual(['市场分层', '运营差异']);
  });
});
