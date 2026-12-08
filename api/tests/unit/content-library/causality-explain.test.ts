import { describe, expect, it } from 'vitest';
import { buildExplainPrompt, parseExplanations, storylineMemberHash } from '../../../src/modules/content-library/storylines/causalityExplain.js';
import type { CausalEdge } from '../../../src/modules/content-library/storylines/causality.js';

const edges: CausalEdge[] = [
  { from: 'e1', to: 'e2', kind: 'raised_again', lagDays: 31, basis: 'temporal' },
  { from: 'e2', to: 'e3', kind: 'led_to_decision', lagDays: 19, basis: 'temporal' },
];

describe('因果 B 解析', () => {
  it('只保留时序边里存在的边，去重，置信度夹到 [0,1]，容忍代码块包裹', () => {
    const raw = '```json\n' + JSON.stringify({ edges: [
      { from: 'e1', to: 'e2', mechanism: '首次讨论未定，下次会议再提', confidence: 1.4 },
      { from: 'e1', to: 'e2', mechanism: '重复', confidence: 0.1 },
      { from: 'e1', to: 'e3', mechanism: 'LLM 自己加的边', confidence: 0.9 },
      { from: 'e2', to: 'e3', mechanism: '   ', confidence: 0.5 },
    ] }) + '\n```';
    expect(parseExplanations(raw, edges)).toEqual([
      { from: 'e1', to: 'e2', mechanism: '首次讨论未定，下次会议再提', confidence: 1 },
    ]);
  });

  it('不是 JSON 或缺 edges 时报错（调用方不写缓存）', () => {
    expect(() => parseExplanations('无法回答', edges)).toThrow();
    expect(() => parseExplanations('{"items":[]}', edges)).toThrow(/edges/);
  });
});

describe('memberHash', () => {
  const ev = [
    { id: 'a', role: 'birth', at: '2026-10-01T00:00:00.000Z', sourceId: 'm1' },
    { id: 'b', role: 'mention', at: '2026-11-01T00:00:00.000Z', sourceId: 'm2' },
  ];
  it('与顺序无关；成员或时间变化则变化', () => {
    expect(storylineMemberHash([...ev].reverse())).toBe(storylineMemberHash(ev));
    expect(storylineMemberHash([...ev, { id: 'c', role: 'decision', at: null, sourceId: 'm3' }])).not.toBe(storylineMemberHash(ev));
    expect(storylineMemberHash([ev[0], { ...ev[1], at: '2026-11-02T00:00:00.000Z' }])).not.toBe(storylineMemberHash(ev));
  });
});

describe('提示词', () => {
  it('包含事件和待解释的边', () => {
    const p = buildExplainPrompt('渠道定价', [{ id: 'e1', role: 'birth', at: '2026-10-01', title: '周会', detail: null }], edges);
    expect(p).toContain('[e1]');
    expect(p).toContain('e2 → e3（led_to_decision，间隔 19 天）');
  });
});
