/**
 * ADR-006 P1.5 · CEO L4 增量跳过（memberHash）与 dependsOnIds 失效传播单测
 *
 * 覆盖三种核心验收场景：
 *   1. 输入不变 → memberHash 一致 → 0 次 LLM 调用（跳过）
 *   2. 输入变化 → 只重算受影响的 axis/建议，未受影响的保持 0 次 LLM 调用
 *   3. 依赖撤回 → 命中 dependsOnIds 的建议标记 basisChanged=true 并显示「依据已变化」
 */
import { describe, it, expect, vi } from 'vitest';
import {
  BASIS_CHANGED_NOTICE,
  computeMemberHash,
  extractAxisFingerprint,
  executeL4WithMemberHash,
  applyDependencyInvalidation,
  handleRelationChangedForCeo,
} from '../../../src/modules/ceo/index.js';
import { handleCeoRun } from '../../../src/modules/ceo/pipelines/runHandlers.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const SCOPE = 'e4e4e4e4-e4e4-e4e4-e4e4-e4e4e4e4e4e4';
const D1 = 'd1000000-0000-0000-0000-000000000001';
const A1 = 'a1000000-0000-0000-0000-000000000001';
const R1 = 'r1000000-0000-0000-0000-000000000001';

describe('P1.5 · computeMemberHash 确定性', () => {
  it('按 ID 排序后计算哈希，与输入数组顺序无关，版本变化必变哈希', () => {
    const h1 = computeMemberHash({
      nodes: [{ id: D1, version: 'v1' }, { id: A1, version: 'v1' }],
      relations: [{ id: 'rel-2', version: 'active' }, { id: 'rel-1', version: 'active' }],
    });
    const h2 = computeMemberHash({
      nodes: [{ id: A1, version: 'v1' }, { id: D1, version: 'v1' }],
      relations: [{ id: 'rel-1', version: 'active' }, { id: 'rel-2', version: 'active' }],
    });
    const h3 = computeMemberHash({
      nodes: [{ id: A1, version: 'v2' }, { id: D1, version: 'v1' }],
      relations: [{ id: 'rel-1', version: 'active' }, { id: 'rel-2', version: 'active' }],
    });
    expect(h1).toBe(h2);
    expect(h3).not.toBe(h1);
  });
});

describe('P1.5 · 场景 1 & 2：输入不变 0 次 LLM，输入变化仅重算受影响部分', () => {
  it('handleCeoRun 检测到 memberHash 未变时跳过 LLM（0 次调用）', async () => {
    const decisionRows = [
      {
        id: D1,
        title: '华东区先做三城试点',
        meeting_id: 'm1',
        is_current: true,
        needs_review: false,
        review_reason: null,
        proposer_name: '陈汀',
        created_at: '2026-11-01T00:00:00Z',
      },
    ];
    const expectedFp = extractAxisFingerprint(
      {
        l3: {
          decisions: [
            {
              ref: 'MD01',
              id: D1,
              title: '华东区先做三城试点',
              meetingId: 'm1',
              isCurrent: true,
              needsReview: false,
              reviewReason: null,
              proposer: '陈汀',
              createdAt: '2026-11-01T00:00:00Z',
            },
          ],
          assumptions: [],
          questions: [],
          risks: [],
          reliability: [],
          entities: [],
        },
      } as any,
      'boardroom-promises',
    );

    const query = vi.fn(async (sql: string) => {
      if (/FROM\s+v_decision_lineage/.test(sql)) return { rows: decisionRows };
      if (sql.includes('ceo:l4-get-member-hash')) {
        return { rows: [{ member_hash: expectedFp.memberHash }] };
      }
      return { rows: [], rowCount: 0 };
    });
    const llm = { isAvailable: () => true, invoke: vi.fn() };

    const res = await handleCeoRun({ db: { query }, llm } as any, {
      id: 'run-skip-1',
      axis: 'boardroom-promises',
      scope_kind: 'project',
      scope_id: SCOPE,
      workspace_id: WS,
      metadata: {},
    });

    expect(res.ok).toBe(true);
    expect(res.result?.skipped).toBe(true);
    expect(res.result?.reason).toBe('member_hash_unchanged');
    expect(llm.invoke).not.toHaveBeenCalled();
  });

  it('仅风险节点变化时：受影响的 situation 重算，未受影响的 boardroom 跳过（0 次 LLM）', async () => {
    const store = new Map<string, string>();
    const db = {
      query: vi.fn(async (sql: string, params: any[] = []) => {
        if (sql.includes('ceo:l4-get-member-hash')) {
          const h = store.get(params[2]);
          return { rows: h ? [{ member_hash: h }] : [] };
        }
        if (sql.includes('ceo:l4-save-fingerprint')) {
          store.set(params[2], params[5]);
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }),
    };

    const boardFp = { memberHash: computeMemberHash({ nodes: [{ id: D1, version: 'v1' }] }), dependsOnIds: [D1] };
    const sitFpV1 = { memberHash: computeMemberHash({ nodes: [{ id: R1, version: 'v1' }] }), dependsOnIds: [R1] };
    const sitFpV2 = { memberHash: computeMemberHash({ nodes: [{ id: R1, version: 'v2' }] }), dependsOnIds: [R1] };

    const boardLlm = vi.fn(async () => 'board-v1');
    const sitLlm = vi.fn(async () => 'sit-out');

    // 初次生成：两者各调 1 次
    await executeL4WithMemberHash({
      db, workspaceId: WS, scopeId: SCOPE, axis: 'boardroom-promises', runId: 'r1', fingerprint: boardFp, runLlm: boardLlm,
    });
    await executeL4WithMemberHash({
      db, workspaceId: WS, scopeId: SCOPE, axis: 'situation-signal', runId: 'r2', fingerprint: sitFpV1, runLlm: sitLlm,
    });
    expect(boardLlm).toHaveBeenCalledTimes(1);
    expect(sitLlm).toHaveBeenCalledTimes(1);

    // 风险 R1 变化（v1 -> v2），决策 D1 不变：仅 situation 重算，boardroom 0 次 LLM
    const b2 = await executeL4WithMemberHash({
      db, workspaceId: WS, scopeId: SCOPE, axis: 'boardroom-promises', runId: 'r3', fingerprint: boardFp, runLlm: boardLlm,
    });
    const s2 = await executeL4WithMemberHash({
      db, workspaceId: WS, scopeId: SCOPE, axis: 'situation-signal', runId: 'r4', fingerprint: sitFpV2, runLlm: sitLlm,
    });

    expect(b2.skipped).toBe(true);
    expect(s2.skipped).toBe(false);
    expect(boardLlm).toHaveBeenCalledTimes(1);
    expect(sitLlm).toHaveBeenCalledTimes(2);
  });
});

describe('P1.5 · 场景 3：dependsOnIds 失效传播与依赖撤回显示「依据已变化」', () => {
  it('applyDependencyInvalidation 只标记受影响建议，依赖撤回时展示「依据已变化」', () => {
    const suggestions = [
      { id: 'sug-1', axis: 'compass-stars', dependsOnIds: [D1, A1], dirty: false },
      { id: 'sug-2', axis: 'situation-signal', dependsOnIds: [R1], dirty: false },
    ];

    const updated = applyDependencyInvalidation(suggestions, {
      changedIds: [],
      retractedIds: [A1],
    });

    expect(updated[0].dirty).toBe(true);
    expect(updated[0].basisChanged).toBe(true);
    expect(updated[0].basisChangedIds).toEqual([A1]);
    expect(updated[0].basisNotice).toBe(BASIS_CHANGED_NOTICE);
    expect(updated[0].basisNotice).toBe('依据已变化');

    // 未依赖 A1 的 sug-2 不受影响
    expect(updated[1].dirty).toBe(false);
    expect(updated[1].basisChanged).toBeUndefined();
    expect(updated[1].basisNotice).toBeUndefined();
  });

  it('relation.changed 携带 retracted 边时触发 ceo:l4-mark-dependent-dirty 并写入 retractedIds', async () => {
    const calls: Array<{ sql: string; params: any[] }> = [];
    const db = {
      query: vi.fn(async (sql: string, params: any[] = []) => {
        calls.push({ sql, params });
        if (sql.includes('ceo:l4-sub-load-relations')) {
          return {
            rows: [
              {
                id: 'rel-retracted',
                workspace_id: WS,
                src_type: 'mn.assumption',
                src_id: A1,
                dst_type: 'mn.decision',
                dst_id: D1,
                meeting_id: 'm1',
                status: 'retracted',
              },
            ],
          };
        }
        if (sql.includes('ceo:l4-sub-load-scopes')) return { rows: [{ scope_id: SCOPE }] };
        if (sql.includes('ceo:l4-mark-dependent-dirty')) {
          return { rows: [{ axis: 'compass-stars', basis_changed: true }], rowCount: 1 };
        }
        return { rows: [], rowCount: 1 };
      }),
    };

    await handleRelationChangedForCeo(db, {
      workspaceId: WS,
      relationIds: ['rel-retracted'],
      cause: 'review.reject',
    });

    const depCall = calls.find((c) => c.sql.includes('ceo:l4-mark-dependent-dirty'));
    expect(depCall).toBeTruthy();
    expect(depCall!.params[3]).toEqual(expect.arrayContaining(['rel-retracted', A1, D1]));
  });
});
