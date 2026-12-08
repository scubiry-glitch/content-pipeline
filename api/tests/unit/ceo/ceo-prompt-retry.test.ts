/**
 * 2026-12-08 实跑：compass-drift-alert / ceo-decisions-capture 在模型调用之后被质量校验拒掉，
 * 一次失败就整轮作废（token 已花）。改为：校验失败时带上错误原因让模型改一次。
 * 另外 drift-alert 的硬证据校验要求逐字命中关键词，但 prompt 从没把这些关键词告诉模型。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { invokeAndValidate } from '../../../src/modules/ceo/pipelines/promptHandlers.js';
import { compassDriftAlertPrompt, driftHardEvidenceFragments } from '../../../src/modules/ceo/prompts/compass-drift-alert.js';
import type { PromptDef } from '../../../src/modules/ceo/prompts/types.js';

type Out = { n: number };

const def: PromptDef<Out> = {
  axis: 'test-axis',
  label: 'test',
  prism: 'compass',
  outputSchema: { parse: (v: any) => { if (typeof v?.n !== 'number') throw new Error('n 必填'); return v; } } as any,
  systemPrompt: () => 'sys',
  userPrompt: () => 'user',
  qualityChecks: [(out) => (out.n >= 3 ? null : `n 太小: ${out.n}`)],
};

function makeDeps(texts: Array<string | Error>) {
  const prompts: string[] = [];
  const invoke = vi.fn(async (input: { prompt: string }) => {
    prompts.push(input.prompt);
    const next = texts.shift();
    if (next instanceof Error) throw next;
    return { text: next ?? '{}', model: 'fake', tokensIn: 1, tokensOut: 1, durationMs: 1 };
  });
  const deps: any = {
    llm: { isAvailable: () => true, invoke },
    db: { query: vi.fn(async () => ({ rows: [] })) },
  };
  return { deps, invoke, prompts };
}

const ctx: any = {};

afterEach(() => {
  delete process.env.CEO_PROMPT_RETRIES;
});

describe('invokeAndValidate 校验失败后带原因重试一次', () => {
  it('质量校验失败 → 第二次 prompt 带上失败原因 → 通过', async () => {
    const { deps, invoke, prompts } = makeDeps(['{"n":1}', '{"n":5}']);
    const r = await invokeAndValidate(deps, def, ctx, 'run-1');
    expect(r.ok).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(prompts[1]).toContain('n 太小: 1');
    expect(prompts[0]).not.toContain('n 太小');
  });

  it('格式校验失败也重试', async () => {
    const { deps, invoke } = makeDeps(['{"x":1}', '{"n":4}']);
    const r = await invokeAndValidate(deps, def, ctx, 'run-2');
    expect(r.ok).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('重试仍失败 → 返回最后一次的错误，最多调用 2 次', async () => {
    const { deps, invoke } = makeDeps(['{"n":1}', '{"n":2}', '{"n":9}']);
    const r = await invokeAndValidate(deps, def, ctx, 'run-3');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('n 太小: 2');
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('模型调用本身报错 → 不重试', async () => {
    const { deps, invoke } = makeDeps([new Error('timeout'), '{"n":9}']);
    const r = await invokeAndValidate(deps, def, ctx, 'run-4');
    expect(r.ok).toBe(false);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('CEO_PROMPT_RETRIES=0 关闭重试', async () => {
    process.env.CEO_PROMPT_RETRIES = '0';
    const { deps, invoke } = makeDeps(['{"n":1}', '{"n":9}']);
    const r = await invokeAndValidate(deps, def, ctx, 'run-5');
    expect(r.ok).toBe(false);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe('compass-drift-alert 把必须引用的硬证据关键词写进 prompt', () => {
  const driftCtx: any = {
    scopeName: '全部',
    strategicLines: [{ id: '11111111-1111-1111-1111-111111111111', name: '主线', kind: 'main', description: null }],
    meetings: [],
    judgments: [],
    counterfactuals: [
      { id: 'c1', rejectedPath: '先做华东再做华南的分阶段扩张', trackingNote: null, nextCheckAt: null, currentValidity: 'invalid', meetingId: null },
    ],
    conceptDrifts: [
      { term: '瓶颈分析', severity: 'high', scopeId: 'scope-1', firstObservedAt: null, lastObservedAt: null, usageCount: 3, misuseCount: 1, usages: [] },
      { term: '全局词', severity: 'critical', scopeId: null, firstObservedAt: null, lastObservedAt: null, usageCount: 3, misuseCount: 1, usages: [] },
    ],
  };

  it('硬证据关键词只取已推翻反事实 + scope 内 high/critical 漂移', () => {
    expect(driftHardEvidenceFragments(driftCtx)).toEqual(['先做华东再做华南', '瓶颈分析']);
  });

  it('userPrompt 列出这些关键词，要求逐字引用', () => {
    const p = compassDriftAlertPrompt.userPrompt(driftCtx);
    expect(p).toContain('必须逐字引用');
    expect(p).toContain('先做华东再做华南');
    expect(p).toContain('瓶颈分析');
  });

  it('质量校验与 prompt 用同一份关键词：命中其一即通过', () => {
    const check = compassDriftAlertPrompt.qualityChecks[3];
    const alert = {
      line_id: '11111111-1111-1111-1111-111111111111', line_name: '主线',
      hypothesis_text: '计划按季度推进主线业务扩张并控制节奏', fact_text: '实际 3 个项目里瓶颈分析被反复误用，节奏失控',
      severity: 'high' as const, source_meeting_id: null,
    };
    expect(check({ alerts: [alert] }, driftCtx)).toBeNull();
    expect(check({ alerts: [{ ...alert, fact_text: '实际 3 个项目节奏失控，进度落后两个月' }] }, driftCtx)).toMatch(/未引用/);
  });

  it('没有硬证据时 prompt 不出现关键词段落', () => {
    const p = compassDriftAlertPrompt.userPrompt({ ...driftCtx, counterfactuals: [], conceptDrifts: [] });
    expect(p).not.toContain('必须逐字引用');
  });
});
