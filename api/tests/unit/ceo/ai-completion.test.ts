import { expect, it, vi } from 'vitest';
import { handleCeoRun } from '../../../src/modules/ceo/pipelines/runHandlers.js';
import type { CeoEngineDeps } from '../../../src/modules/ceo/types.js';

const run = { id: 'r', axis: 'warroom-sandbox', scope_kind: 'library', scope_id: null, workspace_id: 'w', metadata: { sandboxId: 's' } };

it('推演缺模型或输出不完整时标记失败，不保存占位决策树', async () => {
  for (const available of [false, true]) {
    const query = vi.fn(async (sql: string) => ({ rows: sql.includes('SELECT b.topic_text') ? [{ topic_text: '经营决策', lines: [], signals: [] }] : [] }));
    const deps = { db: { query }, llm: { isAvailable: () => available, invoke: async () => ({ text: '{"options":[]}', model: 'test' }) } } as unknown as CeoEngineDeps;
    const result = await handleCeoRun(deps, run);
    expect(result.ok).toBe(false);
    expect(query.mock.calls.some(([sql]) => sql.includes("SET status='failed'"))).toBe(true);
    expect(query.mock.calls.some(([sql]) => sql.includes("SET status='completed'"))).toBe(false);
  }
});

it('缺少战略线时返回待补资料，保留真实报告表', async () => {
  const query = vi.fn(async () => ({ rows: [] }));
  const result = await handleCeoRun({ db: { query } }, { ...run, axis: 'compass-say-do' });
  expect(result.result).toMatchObject({ skipped: true, reason: 'missing_inputs', message: expect.stringContaining('战略线') });
  expect(query.mock.calls.flat().join(' ')).not.toContain('INSERT INTO ceo_say_do_audits');
});

it.each(['g2', 'g3', 'g4'])('旧入口 %s 在工作区缺资料时提示具体原因', async axis => {
  const query = vi.fn(async (_sql: string) => ({ rows: [] }));
  const result = await handleCeoRun({ db: { query } }, { ...run, axis, metadata: {} });
  expect(result).toMatchObject({ ok: true, result: { skipped: true, reason: 'missing_inputs' } });
  expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO'))).toBe(false);
});

it.each([null, 'project'])('提示词的会议、战略及跨会证据始终按工作区取数（scope=%s）', async scopeId => {
  const { loadPromptCtx } = await import('../../../src/modules/ceo/prompts/index.js');
  const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [] }));
  await loadPromptCtx({ query }, { scopeId, workspaceId: 'workspace', runId: 'run' });
  for (const table of ['ceo_strategic_lines', 'ceo_stakeholders', 'mn_counterfactuals', 'mn_consensus_tracks', 'mn_concept_drifts']) {
    const call = query.mock.calls.find(([sql]) => sql.includes('FROM ' + table));
    expect(call?.[0]).toContain('workspace_id');
    expect(call?.[1]).toContain('workspace');
  }
});
