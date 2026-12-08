import { describe, it, expect } from 'vitest';
import {
  discussionEvidence,
  deterministicDiscussionAnalysis,
  matchRelatedDocuments,
  discussionView,
  prepareDiscussionJob,
} from '../../../src/modules/content-library/discussions/evidenceAnalysis.js';
describe('讨论证据与相关文档', () => {
  it('同一分歧保留两方立场和持方，张力保留原有强度，查证任务保留确认语气', () => {
    const evidence = discussionEvidence({
      decisions: [{ content: '决定核实是否具备交付条件' }],
      consensusMap: {
        consensus: [{ point: '保持试点', parties: ['研发', '交付'] }],
        divergence: [
          {
            topic: '验收时间',
            positions: [
              { stance: '周五验收', holders: ['研发'] },
              { stance: '先补测试', holders: ['交付'] },
            ],
          },
        ],
        tensions: [{ essence: '速度与可靠性', type: '路径分歧', intensity: '高' }],
      },
    });
    const d = { id: 'd', title: '试点', subjects: [], evidence };
    const v = discussionView(
      { discussion: d, job: prepareDiscussionJob('ws', null, d), relatedDocuments: [] },
      'evidence',
      0,
    );
    expect(v.decisions).toContain('决定核实是否具备交付条件');
    expect(v.consensusMap.tensions).toContain('速度与可靠性');
    expect(v.evidence.find((e) => e.text === '验收时间')?.positions).toEqual([
      { stance: '周五验收', holders: ['研发'] },
      { stance: '先补测试', holders: ['交付'] },
    ]);
    expect(v.evidence.find((e) => e.text === '保持试点')?.parties).toEqual(['研发', '交付']);
    expect(v.evidence.find((e) => e.text === '速度与可靠性')?.intensity).toBe('高');
  });
  it('基于中文复合词寻找当前候选，并按匹配理由排序', () => {
    const d = { id: 'd', title: '讨论工程验收清单', subjects: ['工程部'], evidence: [] };
    const docs = [
      { id: 'a', title: '试点工程验收清单终版', subjects: ['工程部'] },
      { id: 'b', title: '工程验收细则', subjects: [] },
      { id: 'c', title: '单据说明', subjects: [] },
    ];
    expect(matchRelatedDocuments(d, docs).map((m) => m.id)).toEqual(['a', 'b']);
    expect(matchRelatedDocuments(d, docs, 0)).toEqual([]);
    expect(deterministicDiscussionAnalysis(d).score5).toBeNull();
  });
});
