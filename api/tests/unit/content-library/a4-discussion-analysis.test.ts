// api/tests/unit/content-library/a4-discussion-analysis.test.ts
// A4.5 单元测试：讨论深挖（评分、提炼、抽决策/目标、共识图、相关文档匹配、A4.1 默认关 0 调用与模型成功路径）
import { describe, expect, it } from 'vitest';
import {
  matchRelatedDocuments,
  deterministicDiscussionAnalysis,
  analyzeDiscussionDeep,
  type ModelJobInput,
  type ModelJobResult,
} from '../../../src/modules/content-library/index.js';

describe('A4.5 Discussion Deep Analysis', () => {
  const sampleDiscussion = {
    id: 'disc-1',
    title: '贝壳项目一期验收与灰度策略群聊',
    content: [
      '张三：大家一致同意先把混合检索灰度范围控制在 20% 流量。',
      '李四：决定本周五前完成一期验收清单签署。',
      '王五：目标是在 12 月 20 日前达成 92% 召回率。',
      '赵六：关于是否同步开放重排模型目前仍有分歧，延迟风险待定。',
    ].join('\n'),
    subjects: ['贝壳', '混合检索'],
  };

  const candidateDocs = [
    { id: 'doc-a', title: '贝壳混合检索一期验收规范', subjects: ['贝壳', '混合检索'] },
    { id: 'doc-b', title: '财务报销流程说明', subjects: ['行政'] },
    { id: 'doc-c', title: '混合检索重排延迟压测报告', subjects: ['混合检索'] },
  ];

  it('matches related workspace documents ranked by shared subjects and keywords', () => {
    const related = matchRelatedDocuments(sampleDiscussion, candidateDocs, 5);
    expect(related.map((r) => r.id)).toEqual(['doc-a', 'doc-c']);
    expect(related[0].score).toBeGreaterThan(related[1].score);
    expect(related[0].sharedTerms).toContain('贝壳');
  });

  it('falls back to deterministic extraction with 0 LLM calls when A4.1 discussion_analysis is disabled', async () => {
    let seenJob = '';
    const runJob = async (input: ModelJobInput): Promise<ModelJobResult> => {
      seenJob = input.job;
      return { status: 'disabled', calls: 0 };
    };

    const res = await analyzeDiscussionDeep(
      {
        workspaceId: 'ws-1',
        discussion: sampleDiscussion,
        candidateDocuments: candidateDocs,
      },
      { runJob },
    );

    expect(seenJob).toBe('discussion_analysis');
    expect(res.jobStatus).toBe('disabled');
    expect(res.modelCalls).toBe(0);
    expect(res.source).toBe('deterministic_fallback');
    expect(res.decisions.length).toBeGreaterThanOrEqual(1);
    expect(res.goals.length).toBeGreaterThanOrEqual(1);
    expect(res.consensusMap.agreements.length).toBeGreaterThanOrEqual(1);
    expect(res.consensusMap.divergences.length).toBeGreaterThanOrEqual(1);
    expect(res.relatedDocuments[0].id).toBe('doc-a');
  });

  it('uses validated model output when A4.1 discussion_analysis is enabled', async () => {
    const runJob = async (): Promise<ModelJobResult> => ({
      status: 'generated',
      calls: 1,
      output: JSON.stringify({
        score5: 4.6,
        signalTier: 'high',
        distilledSummary: '团队敲定 20% 流量灰度与周五验收签署，重排模型上线仍存分歧。',
        decisions: ['20% 流量灰度上线', '本周五前完成验收签署'],
        goals: ['12 月 20 日前达成 92% 召回率'],
        consensusMap: {
          agreements: ['控制首轮灰度在 20%'],
          divergences: ['重排模型是否同步开放'],
        },
      }),
    });

    const res = await analyzeDiscussionDeep(
      {
        workspaceId: 'ws-1',
        discussion: sampleDiscussion,
        candidateDocuments: candidateDocs,
      },
      { runJob },
    );

    expect(res.jobStatus).toBe('generated');
    expect(res.modelCalls).toBe(1);
    expect(res.source).toBe('model');
    expect(res.score5).toBe(4.6);
    expect(res.signalTier).toBe('high');
    expect(res.decisions).toContain('20% 流量灰度上线');
    expect(res.relatedDocuments.map((d) => d.id)).toEqual(['doc-a', 'doc-c']);

    const det = deterministicDiscussionAnalysis(sampleDiscussion);
    expect(det.score5).toBeGreaterThanOrEqual(1);
    expect(det.score5).toBeLessThanOrEqual(5);
  });
});
