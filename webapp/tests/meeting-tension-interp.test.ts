import { describe, expect, it } from 'vitest';
import { computeTensionInterp, hasInterp } from '../src/prototype/meeting/_tensionInterp';

describe('computeTensionInterp', () => {
  const axes = {
    knowledge: {
      cognitive_biases: [
        { id: 'b1', bias_type: '锚定效应', where_excerpt: '定价先按去年的预算走' },
        { id: 'b2', bias_type: '幸存者偏差', where_excerpt: '招聘只看成功案例' },
      ],
      mental_models: [{ id: 'm1', model_name: '机会成本', outcome: '定价讨论忽略了渠道成本', correctly_used: false }],
      judgments: [{ id: 'j1', text: '定价要先看客户预算', domain: '商业', generality_score: 0.4 }],
    },
    meta: { affect_curve: { tension_peaks: [{ intensity: 0.4, note: '低峰' }, { intensity: 0.9, note: '高峰' }] } },
  };
  const tensions = [
    { id: 't1', topic: '定价策略', summary: '预算与定价的分歧', intensity: 0.8 },
    { id: 't2', topic: '招聘节奏', summary: '是否继续扩张', intensity: 0.3 },
  ];

  it('按主题关键词配偏差、模型、判断，并按强度排名对应张力峰', () => {
    const r = computeTensionInterp(tensions, axes);
    expect(r.t1.biases.map((b) => b.id)).toEqual(['b1']);
    expect(r.t1.models[0]).toMatchObject({ id: 'm1', correctly_used: false });
    expect(r.t1.judgments.map((j) => j.id)).toEqual(['j1']);
    expect(r.t1.peakNote).toBe('高峰');
    expect(r.t2.biases.map((b) => b.id)).toEqual(['b2']);
    expect(r.t2.peakNote).toBe('低峰');
  });

  it('没有 axes 时为空，hasInterp 为假', () => {
    expect(computeTensionInterp(tensions, null)).toEqual({});
    expect(hasInterp(undefined)).toBe(false);
    expect(hasInterp({ biases: [], models: [], judgments: [] })).toBe(false);
  });
});
