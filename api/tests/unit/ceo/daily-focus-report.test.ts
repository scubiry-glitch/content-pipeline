import { it, expect, vi } from 'vitest';
import { dailyFocusReport, type FocusModel } from '../../../src/modules/ceo/planning/dailyFocusReport.js';
import type { DailyFocusItem } from '../../../src/modules/ceo/planning/types.js';

const entry = (id: string): DailyFocusItem => ({
  id,
  sourceKey: 'mn.commitment:' + id,
  rank: 1,
  basisVersion: 'v1',
  evidenceDay: '2026-12-08',
  priority: 'P1',
  category: 'follow_up',
  title: '事项' + id,
  rationale: '回执待确认',
  actionHint: '联系负责人',
  dependsOnIds: [id],
  dependencies: [],
  confidentiality: 'public',
  basisChanged: false,
  basisNotice: null,
});
const run = (items: DailyFocusItem[], model?: FocusModel) =>
  dailyFocusReport({ dailyFocus: items, memberHash: 'basis', generatedAt: '2026-12-08' }, model);
it('逐条生成后再汇总；坏响应和模型异常各自回退并标低置信', async () => {
  const stages: string[] = [];
  const report = await run([entry('a'), entry('b')], async (stage, payload) => {
    stages.push(stage);
    if (stage === 'summary') {
      expect(payload).toContain('核对发票');
      throw Error('private provider detail');
    }
    return stages.length === 1
      ? JSON.stringify({ brief: '核对发票', action: '联系财务', confidence: 'high' })
      : '{"brief":42}';
  });
  expect(stages).toEqual(['item', 'item', 'summary']);
  expect(report.schemaVersion).toBe('ceo.daily_focus.v2');
  expect(report.items.map((i) => [i.method, i.confidence])).toEqual([
    ['model', 'high'],
    ['fallback', 'low'],
  ]);
  expect(report).toMatchObject({ method: 'fallback', confidence: 'low' });
  expect(report.items[1].action).toBe('联系负责人');
  expect(JSON.stringify(report)).not.toContain('private provider detail');
});
it('工作区关闭时规则照常工作，空报告不调用；敏感依据不送模型汇总', async () => {
  const model = vi.fn(async () => null);
  expect((await run([], model)).items).toEqual([]);
  expect(model).not.toHaveBeenCalled();
  const secret = entry('b');
  secret.dependencies = [
    {
      id: 'private',
      type: 'mn.decision',
      label: 'restricted',
      meetingId: null,
      personId: null,
      confidentiality: 'secret',
    },
  ];
  const r = await run([entry('a'), secret], model);
  expect(model).toHaveBeenCalledTimes(1);
  expect(r.items.every((i) => i.method === 'rule')).toBe(true);
  expect(r.method).toBe('rule');
  expect(await run([entry('x')])).toMatchObject({ method: 'rule', confidence: 'medium' });
});
it('汇总使用条目结果并保留原依据和人工变更提示，全部失败时报告低置信', async () => {
  const a = { ...entry('a'), basisChanged: true };
  const good = await run([a], async (stage) =>
    stage === 'item'
      ? '{"brief":"核对付款","action":"核对回执","confidence":"high"}'
      : '{"headline":"确认付款","actions":["核对回执"]}',
  );
  expect(good).toMatchObject({
    headline: '确认付款',
    method: 'model',
    items: [{ id: 'a', sourceKey: a.sourceKey, basisChanged: true }],
  });
  const failed = await run([a], async () => {
    throw Error('unavailable');
  });
  expect(failed.confidence).toBe('low');
});
