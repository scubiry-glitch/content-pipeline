import { expect, it } from 'vitest';
import { assembleIssues, type LineFact } from '../../../src/modules/content-library/storylines/issues.js';
const decision: LineFact = { id: 'd', meetingId: 'm', kind: 'decision', text: '付款周期七天', at: '2026-01-01' };
it('同一承诺多处引用只计一次，复述合并但保留原话和历次出处', () => {
  const repeated = { ...decision, id: 'd2', text: '付款周期七天。', meetingId: 'm2', at: '2026-01-02' };
  const action = { ...decision, id: 'a', text: '提交成本表', kind: 'commitment' as const, implements: 'd' };
  const issues = assembleIssues([decision, action, repeated, action]);
  expect(issues).toHaveLength(1);
  expect(issues[0].facts).toHaveLength(2);
  expect(issues[0].facts.find((f) => f.kind === 'decision')?.sources.map((s) => s.id)).toEqual(['d', 'd2']);
});
it('反对、条件、金额、履约人、不同期限和不相关业务不能被同一主体覆盖', () => {
  const variants = ['反对付款周期七天', '验收后付款周期七天', '付款周期三天', '付款周期+7天', '付款周期-7天'].map(
    (text, i) => ({ ...decision, id: 'd' + i, text }),
  );
  const a = { ...decision, id: 'c', kind: 'commitment' as const, owner: '甲', due: '2026-02-01', implements: 'd' };
  const issues = assembleIssues([
    decision,
    ...variants,
    a,
    { ...a, id: 'b', owner: '乙' },
    { ...a, id: 'z', due: '2026-02-03' },
    { ...decision, id: 'device', text: '更新展厅设备' },
  ]);
  expect(issues).toHaveLength(2);
  expect(issues.find((i) => i.facts.some((f) => f.id === 'd'))?.facts).toHaveLength(9);
});
it('风险和争议独立保留，输入顺序不影响分组', () => {
  const risk = { ...decision, id: 'r', kind: 'risk' as const, text: '账务异常', related: 'd' };
  const objection = { ...decision, id: 't', kind: 'tension' as const, text: '存在异议', related: 'd' };
  expect(assembleIssues([risk, objection, decision])).toEqual(assembleIssues([decision, risk, objection]));
  expect(assembleIssues([risk, objection, decision])[0].facts).toHaveLength(3);
});

it('结构化议题用实际问题分组，仅折叠等义问题，重启和不同议题分开保留', () => {
  const a = ['议题：交货日期', '议题：交付时间', '议题：交货日期。重新启动', '议题：退款机制'];
  const issues = assembleIssues(a.map((text, i) => ({ id: String(i), kind: 'question', text, at: null })));
  expect(issues.map((i) => i.label)).toEqual(['交付日期', '退款流程']);
  expect(issues[0].facts.map((f) => f.sources.length)).toEqual([2, 1]);
});

it('循环引用和跨项目的替代边不串联议题', () => {
  const a = { ...decision, supersedes: 'b' };
  const b = { ...decision, id: 'b', text: '改用托管', supersedes: 'd' };
  expect(assembleIssues([a, b])).toHaveLength(2);
  expect(
    assembleIssues([
      { ...decision, project: 'p' },
      { ...b, project: 'other' },
    ]),
  ).toHaveLength(2);
});
