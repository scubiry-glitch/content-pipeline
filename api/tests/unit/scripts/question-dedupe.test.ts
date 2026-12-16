// question-dedupe 纯逻辑单测：精确折叠、n-gram 聚类、提示词、模型输出解析校验、计划组装、LLM JSON 抠取
import { describe, expect, it } from 'vitest';
import {
  collapseExact, ngramClusters, buildJudgePrompt, parseJudgement, planMeeting,
  normalizeQuestionText, JUDGE_SYSTEM,
  type QItem, type QRow, type CandidateCluster,
} from '../../../src/scripts/meetings/question-dedupe/group.js';
import { extractJson } from '../../../src/scripts/meetings/question-dedupe/llm.js';

const row = (id: string, text: string, createdAt: string): QRow => ({ id, text, createdAt, source: 'llm_extracted' });

describe('normalizeQuestionText', () => {
  it('小写、去除全部空白（含全角）', () => {
    expect(normalizeQuestionText('  A B　C ')).toBe('abc');
  });
  it('空串安全', () => {
    expect(normalizeQuestionText('')).toBe('');
  });
});

describe('collapseExact', () => {
  it('归一化同文折叠，rowIds 按时间升序，代表文本取最早', () => {
    const items = collapseExact([
      row('b', '旅居资产画像标准是什么？', '2026-11-01T00:00:00Z'),
      row('a', '旅居资产画像标准是   什么？', '2026-09-01T00:00:00Z'),
      row('c', '另一个不同的问题', '2026-10-01T00:00:00Z'),
    ]);
    expect(items).toHaveLength(2);
    const g = items.find((i) => i.rowIds.length === 2) as QItem;
    expect(g.rowIds).toEqual(['a', 'b']);
    expect(g.text).toBe('旅居资产画像标准是   什么？'); // 代表文本取最早一条原文
  });
  it('空白差异归一化后视为同文', () => {
    expect(collapseExact([row('a', 'X？'), row('b', 'x　？')])).toHaveLength(1);
  });
});

describe('ngramClusters', () => {
  const items = collapseExact([
    row('1', '稳定的现金流这个东西谁谈比较合适呢？是设计师谈还是其他人', '2026-01-01T00:00:00Z'),
    row('2', '稳定的现金流这个东西谁谈比较合适呢？是设计师谈还是其他人谈', '2026-02-01T00:00:00Z'),
    row('3', '完全无关的另一个话题：午饭吃什么', '2026-03-01T00:00:00Z'),
  ]);
  it('换措辞同问聚成一簇，无关条目不成簇', () => {
    const cl = ngramClusters(items);
    expect(cl).toHaveLength(1);
    expect(cl[0].items.map((i) => i.n).sort()).toEqual([1, 2]);
    expect(cl[0].c).toBe(1);
  });
  it('阈值提高后弱相似掉出候选', () => {
    const cl = ngramClusters(items, { threshold: 0.98 });
    expect(cl).toHaveLength(0); // 0.96 < 0.98
  });
  it('传递闭包：A~B 强、B~C 中、A~C 弱 → 三条同簇', () => {
    const items2 = collapseExact([
      row('p', '装修贷款定价如何与成本、装修金额建立比例关系', '2026-01-01T00:00:00Z'),
      row('q', '定价如何与成本、装修金额建立具体的比例关系？', '2026-02-01T00:00:00Z'),
      row('r', '如何将定价与成本、装修金额建立一个比例关系', '2026-03-01T00:00:00Z'),
    ]);
    const cl = ngramClusters(items2, { threshold: 0.3 });
    expect(cl).toHaveLength(1);
    expect(cl[0].items).toHaveLength(3);
  });
  it('高频 gram（拉链过长）不参与配对', () => {
    const noisy = collapseExact([
      row('a', '的方面的方面的方面的方面甲', '2026-01-01T00:00:00Z'),
      row('b', '的方面的方面的方面的方面乙', '2026-02-01T00:00:00Z'),
    ]);
    // 「的方面」重复导致拉链超长；即使如此这两条仍可通过其他 gram 相配——构造拉链爆炸用例验证不崩
    expect(() => ngramClusters(noisy)).not.toThrow();
  });
});

describe('buildJudgePrompt', () => {
  it('簇局部编号 + 参考条目 + 批量截断', () => {
    const cl = [
      cluster(1, [['现金流谁谈', '2026-01-01T00:00:00Z'], ['现金流由谁谈合适', '2026-02-01T00:00:00Z']]),
      cluster(2, [['定价怎么定', '2026-03-01T00:00:00Z'], ['定价如何与成本挂钩', '2026-04-01T00:00:00Z']]),
    ];
    const p = buildJudgePrompt(cl, [{ id: '12345678-aaaa', text: '人工问题' }], 24);
    expect(p.user).toContain('簇1：');
    expect(p.user).toContain('1. 现金流谁谈');
    expect(p.user).toContain('M1. [id=12345678]');
    expect(p.clusterCount).toBe(cl.length);
    const small = buildJudgePrompt(cl, [], 1);
    expect(small.clusterCount).toBe(1);
  });
});

const cluster = (c: number, specs: Array<[text: string, createdAt: string]>): CandidateCluster => ({
  c,
  items: specs.map(([text, createdAt], i) => ({ n: i + 1, text, rowIds: [`r${c}-${i + 1}`], createdAt })),
});

describe('parseJudgement', () => {
  const clusters: CandidateCluster[] = [
    cluster(1, [['A 原始', '2026-01-01T00:00:00Z'], ['A 换措辞', '2026-02-01T00:00:00Z']]),
    cluster(2, [['B 一', '2026-03-01T00:00:00Z'], ['B 二', '2026-04-01T00:00:00Z']]),
  ];
  const manual = [{ id: '12345678-manual', text: '人工' }];

  it('same=true + 高置信 → 执行，keeper 默认最早', () => {
    const raw = JSON.stringify({ clusters: [{ c: 1, same: true, keep: 'earliest', confidence: 'high', reason: '同一缺口' }] });
    const j = parseJudgement(raw, [clusters[0]], manual, { minConfidence: 'high' });
    expect(j.groups).toHaveLength(1);
    expect(j.groups[0].keeperRowId).toBe('r1-1');
    expect(j.groups[0].rowIds).toEqual(['r1-1', 'r1-2']);
    expect(j.errors).toHaveLength(0);
  });
  it('preferLater 需要簇内序号且更晚', () => {
    const raw = JSON.stringify({ clusters: [{ c: 1, same: true, keep: 'earliest', preferLater: 2, confidence: 'high', reason: '带主体更具体' }] });
    const j = parseJudgement(raw, [clusters[0]], manual);
    expect(j.groups[0].keeperRowId).toBe('r1-2');
    expect(j.groups[0].keepReason).toContain('更具体');
  });
  it('preferLater 越界回退最早', () => {
    const raw = JSON.stringify({ clusters: [{ c: 1, same: true, keep: 'earliest', preferLater: 9, confidence: 'high', reason: 'x' }] });
    expect(parseJudgement(raw, [clusters[0]], manual).groups[0].keeperRowId).toBe('r1-1');
  });
  it('same=false → 不执行', () => {
    const raw = JSON.stringify({ clusters: [{ c: 1, same: false, confidence: 'high', reason: '不同子问题' }] });
    const j = parseJudgement(raw, [clusters[0]], manual);
    expect(j.groups).toHaveLength(0);
    expect(j.errors).toHaveLength(0);
  });
  it('低置信度不执行', () => {
    const raw = JSON.stringify({ clusters: [{ c: 1, same: true, keep: 'earliest', confidence: 'medium', reason: '拿不太准' }] });
    const j = parseJudgement(raw, [clusters[0]], manual, { minConfidence: 'high' });
    expect(j.groups).toHaveLength(0); // 低于精度阈值 → 不产生执行组（宁漏勿错）
  });
  it('缺 reason / 缺席簇 → 记错误不执行', () => {
    const raw = JSON.stringify({ clusters: [{ c: 1, same: true, keep: 'earliest', confidence: 'high', reason: '' }, { c: 99, same: true, reason: 'x', confidence: 'high' }] });
    const j = parseJudgement(raw, clusters, manual);
    expect(j.errors.join()).toContain('缺 reason');
    expect(j.errors.join()).toContain('未被模型回应'); // 簇2 没被回应
    expect(j.groups).toHaveLength(0);
  });
  it('manualMatches 前缀匹配', () => {
    const raw = JSON.stringify({ clusters: [{ c: 1, same: false, reason: '与参考无关', confidence: 'high' }], manualMatches: [{ c: 1, item: 1, manualId: '12345678', reason: '等价' }] });
    const j = parseJudgement(raw, clusters, manual);
    expect(j.manualMatches).toEqual([{ rowId: 'r1-1', manualId: '12345678-manual', reason: '等价' }]);
  });
  it('完全不是 JSON → errors', () => {
    expect(parseJudgement('我觉得没有重复', clusters, manual).errors.length).toBeGreaterThan(0);
  });
});

describe('planMeeting', () => {
  const rows: QRow[] = [
    row('a', '同文 A', '2026-01-01T00:00:00Z'),
    row('b', '同文A', '2026-02-01T00:00:00Z'),
    row('c', '语义甲', '2026-03-01T00:00:00Z'),
    row('d', '语义甲换措辞', '2026-04-01T00:00:00Z'),
    row('e', '语义乙', '2026-05-01T00:00:00Z'),
  ];
  it('确定性精确组先执行；模型组避开已占行；低置信入缓议', () => {
    const items = collapseExact(rows);
    const clusters = ngramClusters(items);
    const judged = {
      groups: [
        { rowIds: ['c', 'd'], keeperRowId: 'c', keepReason: '', confidence: 'high' as const, modelReason: '同一件事' },
        { rowIds: ['b', 'e'], keeperRowId: 'b', keepReason: '', confidence: 'high' as const, modelReason: '被精确组占用后剔除' },
        { rowIds: ['a', 'e'], keeperRowId: 'a', keepReason: '', confidence: 'low' as const, modelReason: '低置信' },
      ],
      manualMatches: [],
      errors: [],
    };
    const plan = planMeeting('m1', 'ws1', rows, clusters, judged, { inputTokens: 10, outputTokens: 5 }, 100);
    expect(plan.semanticGroups).toHaveLength(2); // 精确 a/b + 语义 c/d
    const exact = plan.semanticGroups.find((g) => g.keeperRowId === 'a') as { retractRowIds: string[] };
    expect(exact.retractRowIds).toEqual(['b']);
    const sem = plan.semanticGroups.find((g) => g.keeperRowId === 'c') as { retractRowIds: string[] };
    expect(sem.retractRowIds).toEqual(['d']);
    expect(plan.exactCollapses).toBe(1);
    expect(plan.clusterCount).toBe(clusters.length);
  });
});

describe('extractJson', () => {
  it('裸 JSON / 围栏 / 前后废话都能抠', () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('结果如下：\n```json\n{"clusters":[]}\n```\n以上')).toEqual({ clusters: [] });
    expect(extractJson('没有对象')).toBeNull();
  });
  it('系统提示词要求只输出 JSON 且保守合并', () => {
    expect(JUDGE_SYSTEM).toContain('宁可漏合');
    expect(JUDGE_SYSTEM).toContain('manualMatches');
  });
});
