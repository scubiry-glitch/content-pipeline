/** ADR-007 G4.3 缺口 C1/C2：会议分析 staged 与 CEO 房间功能的模型用量要记进 mn_runs.cost_tokens */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withCostRecording } from '../../../src/modules/ceo/pipelines/runHandlers.js';

describe('C2 · CEO 房间功能：每次 invoke 后累加成本', () => {
  it('结果原样返回，并对本 run 写一次 cost_tokens', async () => {
    const writes: unknown[][] = [];
    const deps = {
      db: { query: async (_sql: string, params?: unknown[]) => { writes.push(params ?? []); return { rows: [] }; } },
      llm: { isAvailable: () => true, invoke: async () => ({ text: 'ok', tokensIn: 100, tokensOut: 20, durationMs: 5, model: 'glm-5.3-flash' }) },
    } as any;
    const wrapped = withCostRecording(deps, 'run-1');
    expect(wrapped.llm!.isAvailable()).toBe(true);
    const r = await wrapped.llm!.invoke({ prompt: 'x' } as any);
    expect(r.text).toBe('ok');
    expect(writes).toHaveLength(1);
    expect(writes[0].slice(0, 3)).toEqual(['run-1', 120, 5]);
  });

  it('6 个房间功能在派发处都包了记账', () => {
    const src = readFileSync(join(__dirname, '../../../src/modules/ceo/pipelines/runHandlers.ts'), 'utf8');
    for (const fn of ['runSayDoAudit', 'runBlindspotRadar', 'runDelayShape', 'runPremortem', 'runConsistencyCheck', 'runThreeQuestions']) {
      expect(src, fn).toContain(`${fn}(withCostRecording(deps, run.id),`);
    }
  });
});

describe('C1 · 会议分析 staged 模式在用量计数器里执行', () => {
  it('runEngine 的 staged 分支包在 llmUsageStorage.run(counter, …) 里（漏包则 cost_tokens 恒为 0）', () => {
    const src = readFileSync(join(__dirname, '../../../src/modules/meeting-notes/runs/runEngine.ts'), 'utf8');
    expect(src).toMatch(/llmUsageStorage\.run\(counter, \(\) => runStagedMode\(/);
  });
});
