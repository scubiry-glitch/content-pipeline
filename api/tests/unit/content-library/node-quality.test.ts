import { expect, it } from 'vitest';
import { fallbackScore, scoreNodes, tierByDomain, type ScoreNode, type Score } from '../../../src/modules/content-library/quality/scoring.js';

const base: ScoreNode = { id: 'a', title: '预算决定', summary: '风险，拨付100万元。', domain: 'fixture', mode: 'absolute', rubric: '支持渠道决策', weight: 0.5 };

it('按五维权重重算总分，模型的总分不覆盖细则；无效维度和漏项逐条回退', async () => {
  const calls: string[] = [];
  const rows = [base, { ...base, id: 'b' }, { ...base, id: 'c' }];
  const result = await scoreNodes('ws', rows, async input => {
    calls.push(input.prompt);
    const dims = { 决策性: 1, 信息密度: 0, 张力: 0, 业务价值: 0, 时效: 0 };
    return {
      status: 'generated', calls: 1, output: JSON.stringify({
        scores: [
          { id: 'a', score: 1, dims, reasons: ['明确了方向'] }, { id: 'b', dims: { ...dims, 时效: 12 } }, { id: 'foreign', dims },
        ]
      })
    };
  });
  expect(result.llmCalls).toBe(1);
  expect(result.scores[0]).toMatchObject({ id: 'a', score: 0.3, score5: 1.5, source: 'semantic' });
  expect(result.scores.slice(1)).toEqual(rows.slice(1).map(fallbackScore));
  expect(calls[0]).toContain('支持渠道决策');
});

it('服务失败、额度用尽或开关关闭时输出相同的确定性评分，群权重最多调整 0.1', async () => {
  const failed = await scoreNodes('ws', [base], async () => ({ status: 'failed', calls: 1, error: 'fixture' }));
  const disabled = await scoreNodes('ws', [base], async () => ({ status: 'disabled', calls: 0 }));
  expect(failed.scores).toEqual(disabled.scores);
  expect(disabled.scores).toEqual([fallbackScore(base)]);
  expect(fallbackScore({ ...base, weight: 0 }).score).toBeCloseTo(fallbackScore(base).score - 0.1);
});

it('相对域仅在至少四个同域节点时启用分位，重排得到相同结果', () => {
  const make = (id: string, raw: number): Score => ({ ...fallbackScore({ ...base, id }), score: raw, tier: 'mid', score5: raw * 5 });
  const items = [make('b', 0.8), make('a', 0.9), make('d', 0.2), make('c', 0.4)];
  expect(tierByDomain(items, 'relative').map(x => x.tier)).toEqual(['high', 'high', 'low', 'mid']);
  expect(tierByDomain([...items].reverse(), 'relative').reverse()).toEqual(tierByDomain(items, 'relative'));
  expect(tierByDomain(items.slice(0, 3), 'relative')).toEqual(items.slice(0, 3));
});

it('空壳直接 B3，已有人为保护或未启用时零调用、零状态修改', async () => {
  const { healDiscussion } = await import('../../../src/modules/content-library/quality/healing.js');
  const node = {
    ...base, title: '记录', summary: '', body: '# 标题\n- ', basis: 'v1', enabled: true, protected: false,
    subjects: [], concepts: [], existingFields: [], review: null
  };
  const never = async () => { throw Error('unexpected'); };
  for (const over of [{ enabled: false }, { protected: true }]) {
    expect(await healDiscussion('ws', { ...node, ...over }, never)).toMatchObject({ llmCalls: 0, write: false });
  }
  expect(await healDiscussion('ws', { ...node, priorScore5: 4.3 }, never)).toMatchObject({ status: 'pass', write: false });
  const result = await healDiscussion('ws', node, never);
  expect(result).toMatchObject({ status: 'downgrade', llmCalls: 0, write: true, review: { archivedBySelfHeal: true, score: { tier: 'low' } } });
  expect(await healDiscussion('ws', { ...node, review: result.review }, never)).toMatchObject({ status: 'downgrade', write: false, llmCalls: 0 });
});

it('B1 排入重拆，B2 只补原文可定位的缺项，连续三轮未达 4 分交人工', async () => {
  const { healDiscussion } = await import('../../../src/modules/content-library/quality/healing.js');
  const body = '渠道团队正在回顾各地区的流程差异，需要进一步核实经办环节。'.repeat(4);
  const node = {
    ...base, title: '记录', summary: body, body, basis: 'v1', enabled: true, protected: false,
    subjects: ['主体'], concepts: ['议题'], existingFields: ['expertView' as const], review: null
  };
  const split = await healDiscussion('ws', node, async input => input.job === 'semantic_score'
    ? { status: 'disabled', calls: 0 } : { status: 'generated', calls: 1, output: JSON.stringify({ verdict: 'split_error', reason: '指向另一主体', suggestedSubject: '另一个主体' }) });
  expect(split).toMatchObject({ status: 'resplit-queued', review: { needsResplit: true, subjectHint: '另一个主体' } });
  const rounds: number[] = [];
  const healed = await healDiscussion('ws', node, async (input, validate) => {
    if (input.job === 'semantic_score') return { status: 'disabled', calls: 0 };
    const output = input.revision.startsWith('heal-diagnosis')
      ? JSON.stringify({ verdict: 'under_enriched', reason: '可补核查', weakDims: ['factCheck', 'fiveW2H', 'expertView'] })
      : JSON.stringify({ fields: { factCheck: [{ quote: '渠道团队正在回顾各地区的流程差异' }], fiveW2H: [{ quote: '此句并无原文' }], expertView: [{ quote: '渠道团队' }] } });
    if (input.revision.startsWith('heal-enrich')) rounds.push(1);
    validate(output);
    return { status: 'generated', calls: 1, output };
  });
  expect(healed).toMatchObject({ status: 'flag-human', review: { rounds: 3, needsHuman: true } });
  expect(healed.review?.enrichment).toEqual({ factCheck: [{ quote: '渠道团队正在回顾各地区的流程差异' }] });
  expect(rounds).toHaveLength(3);
});
