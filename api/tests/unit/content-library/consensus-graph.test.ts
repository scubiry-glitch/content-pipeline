import { describe, expect, it } from 'vitest';
import { buildConsensusGraph, type Claim } from '../../../src/modules/content-library/retrieval/consensusGraph.js';
import { likePatterns, queryTerms, rankHits } from '../../../src/modules/content-library/retrieval/knowledgeSearch.js';

const claim = (sourceId: string, subject: string, predicate: string, object: string, factId: string, confidence = 0.8): Claim => ({
  sourceId, sourceKind: sourceId.startsWith('m') ? 'meeting' : 'document', sourceTitle: sourceId,
  subject, predicate, object, confidence, factId,
});

const claims = [
  claim('doc1', '个贷不良率', '趋势', '上升', 'f1'),
  claim('mtg1', '个贷不良率 ', '趋势', '上升', 'f2', 0.6),
  claim('doc2', '个贷不良率', '趋势', '企稳', 'f3'),
  claim('doc1', '汽车分期', '规模', '扩张', 'f4'),
  claim('mtg2', '汽车分期', '规模', '扩张', 'f5'),
  claim('doc3', '信用卡', '额度', '收紧', 'f6'),
];

describe('共识 / 分歧图', () => {
  it('结构快照', () => {
    expect(buildConsensusGraph(claims, [
      { sourceId: 'expert_knowledge:k1', expertId: 'E04-05', title: '专家笔记', snippet: '……', shared: false },
    ])).toMatchSnapshot();
  });

  it('分类：分歧 / 共识 / 单一来源；空白差异归一', () => {
    const g = buildConsensusGraph(claims);
    expect(g.summary).toEqual({ consensus: 1, disagreement: 1, single: 1 });
    const npl = g.topics.find((t) => t.subject === '个贷不良率')!;
    expect(npl.status).toBe('disagreement');
    expect(npl.positions.map((p) => [p.object, p.sources])).toEqual([['上升', ['doc1', 'mtg1']], ['企稳', ['doc2']]]);
    expect(npl.positions[0].avgConfidence).toBe(0.7);
  });

  it('边：同立场 agree、不同立场 disagree，单一来源不出边', () => {
    const g = buildConsensusGraph(claims);
    expect(g.edges.filter((e) => e.topicKey.startsWith('个贷')).map((e) => `${e.type}:${e.from}-${e.to}`)).toEqual([
      'agree:doc1-mtg1', 'disagree:doc1-doc2', 'disagree:doc2-mtg1',
    ]);
    expect(g.edges.some((e) => e.topicKey.startsWith('信用卡'))).toBe(false);
  });

  it('输入顺序不影响输出', () => {
    expect(buildConsensusGraph([...claims].reverse())).toEqual(buildConsensusGraph(claims));
  });
});

describe('检索工具函数', () => {
  it('关键词拆分去重，LIKE 通配符被转义', () => {
    expect(queryTerms('  个贷   风险 个贷 ')).toEqual(['个贷', '风险']);
    expect(likePatterns(['50%_a'])).toEqual(['%50\\%\\_a%']);
  });

  it('排序确定：分数 → 种类 → ID', () => {
    const hit = (kind: any, id: string, score: number) => ({ source: { kind, id, title: null, workspaceId: 'w', shared: false }, snippet: '', score });
    expect(rankHits([hit('fact', 'b', 1), hit('document', 'z', 1), hit('meeting', 'y', 1), hit('fact', 'a', 3)], 3)
      .map((h) => h.source.id)).toEqual(['a', 'y', 'z']);
  });
});
