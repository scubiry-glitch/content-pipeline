// api/tests/unit/content-library/a4-storyline-synthesis.test.ts
// A4.2 单元测试：故事线综述（文档预计算优先复用、A4.1 开关关闭 0 调用、人工确认目标防覆盖、≤5 条线批跑上限）
import { describe, expect, it } from 'vitest';
import {
  extractPrecomputedEnrichments,
  synthesizeStoryline,
  runBatchStorylineSynthesis,
  type StorylineSynthesisMember,
} from '../../../src/modules/content-library/index.js';
import type { ModelJobInput, ModelJobResult } from '../../../src/modules/content-library/index.js';

function createGoalDb(initial?: { line_key: string; goal: string; confirmed: boolean }) {
  const store = new Map<string, any>();
  if (initial) {
    store.set(`ws-1:${initial.line_key}`, {
      workspace_id: 'ws-1',
      line_key: initial.line_key,
      goal: initial.goal,
      confirmed: initial.confirmed,
      source: initial.confirmed ? 'manual' : 'auto',
      updated_by: 'human',
      updated_at: '2026-12-08T00:00:00.000Z',
    });
  }
  return {
    store,
    async query(sql: string, params: unknown[] = []) {
      const q = sql.trim();
      if (/^SELECT \* FROM content_storyline_goals/i.test(q)) {
        const row = store.get(`${params[0]}:${params[1]}`);
        return { rows: row ? [row] : [] };
      }
      if (/^INSERT INTO content_storyline_goals/i.test(q)) {
        const [ws, key, goal, confirmed, source, updatedBy] = params;
        const k = `${ws}:${key}`;
        const prev = store.get(k);
        if (prev && prev.confirmed && source !== 'manual') {
          return { rows: [] };
        }
        const next = {
          workspace_id: ws,
          line_key: key,
          goal,
          confirmed,
          source,
          updated_by: updatedBy,
          updated_at: new Date().toISOString(),
        };
        store.set(k, next);
        return { rows: [next] };
      }
      return { rows: [] };
    },
  };
}

describe('A4.2 Storyline Synthesis', () => {
  const members: StorylineSynthesisMember[] = [
    {
      id: 'doc-1',
      kind: 'document',
      title: 'Q4 检索架构方案',
      at: '2026-12-01',
      excerpt: '完成 pgvector + BM25 混合检索上线。',
      enrichment: {
        fiveW2H: { what: '混合检索上线', who: '检索组', when: '2026-Q4' },
        factCheck: { claims: [{ claim: '召回率 91%', status: 'verified' }] },
        consensusMap: { agreements: [{ topic: '先保留关键词降级路径' }], divergences: [{ topic: '是否引入重排模型' }] },
      },
    },
    {
      id: 'mtg-1',
      kind: 'meeting_question',
      title: '检索延迟评审会',
      at: '2026-12-03',
      excerpt: '确认 P95 延迟控制在 300ms 内。',
    },
  ];

  it('reuses document precomputed 5W2H, factCheck, and consensus without any LLM call', () => {
    const pre = extractPrecomputedEnrichments(members);
    expect(pre.fiveW2H.what).toBe('混合检索上线');
    expect(pre.factCheck.claims).toHaveLength(1);
    expect(pre.consensus.agreements).toContain('先保留关键词降级路径');
    expect(pre.consensus.divergences).toContain('是否引入重排模型');
    expect(pre.reusedDocumentCount).toBe(1);
  });

  it('returns precomputed fallback with 0 LLM calls when A4.1 summary job is disabled', async () => {
    const db = createGoalDb();
    let seenJob = '';
    const runJob = async (input: ModelJobInput): Promise<ModelJobResult> => {
      seenJob = input.job;
      return { status: 'disabled', calls: 0 };
    };

    const res = await synthesizeStoryline(
      db as any,
      { workspaceId: 'ws-1', lineKey: 'line-search', label: '混合检索', members },
      { runJob },
    );

    expect(seenJob).toBe('summary');
    expect(res.jobStatus).toBe('disabled');
    expect(res.modelCalls).toBe(0);
    expect(res.fiveW2H.what).toBe('混合检索上线');
    expect(res.factCheck.claims).toHaveLength(1);
  });

  it('never overwrites a human-confirmed storyline goal when LLM synthesis runs', async () => {
    const db = createGoalDb({
      line_key: 'line-search',
      goal: '人工锁定目标：年底前完成生产灰度',
      confirmed: true,
    });
    const runJob = async (): Promise<ModelJobResult> => ({
      status: 'generated',
      calls: 1,
      output: JSON.stringify({
        goal: '模型猜测的新目标（不应覆盖）',
        judgment: '架构已定型，剩余风险在重排延迟。',
        conclusions: ['关键词降级路径达成共识'],
        keyFacts: ['P95 延迟目标 300ms'],
        fiveW2H: { how: '混合召回 + 规则融合' },
        factCheck: { claims: [{ claim: 'P95 < 300ms', status: 'pending' }] },
      }),
    });

    const res = await synthesizeStoryline(
      db as any,
      { workspaceId: 'ws-1', lineKey: 'line-search', label: '混合检索', members },
      { runJob },
    );

    expect(res.jobStatus).toBe('generated');
    expect(res.modelCalls).toBe(1);
    expect(res.goal).toBe('人工锁定目标：年底前完成生产灰度');
    expect(res.goalPreserved).toBe(true);
    // Precomputed fiveW2H.what preserved, LLM supplemented how
    expect(res.fiveW2H.what).toBe('混合检索上线');
    expect(res.fiveW2H.how).toBe('混合召回 + 规则融合');
    // Both precomputed and LLM claims merged
    expect(res.factCheck.claims.length).toBe(2);
    expect(db.store.get('ws-1:line-search').goal).toBe('人工锁定目标：年底前完成生产灰度');
  });

  it('caps batch trial run to at most maxLines (default 5)', async () => {
    const db = createGoalDb();
    const lines = Array.from({ length: 8 }, (_, i) => ({
      lineKey: `line-${i + 1}`,
      label: `线 ${i + 1}`,
      members,
    }));
    let invoked = 0;
    const batch = await runBatchStorylineSynthesis(db as any, 'ws-1', lines, {
      runJob: async () => {
        invoked++;
        return { status: 'disabled', calls: 0 };
      },
    });
    expect(invoked).toBe(5);
    expect(batch.processed).toBe(5);
    expect(batch.skipped).toBe(3);
  });
});
