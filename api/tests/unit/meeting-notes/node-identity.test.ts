/**
 * ADR-005 G0.3 · 节点身份稳定（§5.1）
 *
 * 重跑同一场会议：新抽出的节点按 (meeting, kind) 与旧节点匹配（anchor_turns 重叠优先，
 * 其次文本相似度），匹配上的沿用 UUID 做 upsert，没匹配上的旧行标为 retracted（软删除）。
 * 人工数据（source 不在自动来源里）不参与匹配、不被改动。读取路径过滤 retracted。
 */
import { describe, it, expect, vi } from 'vitest';
import {
  textSimilarity,
  matchNodes,
  extractAnchorTurns,
  rewriteInsertWithIdentity,
} from '../../../src/modules/meeting-notes/runs/nodeIdentity.js';
import { persistClaudeAxes } from '../../../src/modules/meeting-notes/runs/persistClaudeAxes.js';
import { MeetingNotesEngine } from '../../../src/modules/meeting-notes/MeetingNotesEngine.js';
import { composeAnalysisFromAxes } from '../../../src/modules/meeting-notes/runs/composeAnalysis.js';

const M1 = '11111111-1111-1111-1111-111111111111';

describe('textSimilarity', () => {
  it('完全相同（忽略空白/标点/大小写）为 1，无关文本接近 0', () => {
    expect(textSimilarity('先做华东 试点。', '先做华东试点')).toBe(1);
    expect(textSimilarity('先做华东试点', '预算砍掉三成')).toBeLessThan(0.2);
  });
  it('小幅改写仍高于 0.6', () => {
    expect(textSimilarity('Q3 先在华东做两家门店试点', 'Q3 先在华东做 2 家门店试点')).toBeGreaterThan(0.6);
  });
});

describe('matchNodes', () => {
  const old = [
    { id: 'd1', text: '先在华东做两家门店试点', anchorTurns: [12, 13] },
    { id: 'd2', text: '预算削减 30%', anchorTurns: [40] },
    { id: 'd3', text: '暂停海外招聘', anchorTurns: [77] },
  ];
  it('顺序打乱 + 轻微改写仍沿用原 id；没匹配上的旧行进入 retract', () => {
    const r = matchNodes(old, [
      { text: '预算削减30%' },
      { text: '先在华东做 2 家门店试点' },
      { text: '全新决策：上线会员体系' },
    ]);
    expect(r.matches).toEqual(['d2', 'd1', null]);
    expect(r.retractIds).toEqual(['d3']);
  });
  it('anchor 重叠时允许较低的文本相似度', () => {
    const r = matchNodes(old, [{ text: '海外招聘冻结到年底', anchorTurns: [77, 78] }]);
    expect(r.matches).toEqual(['d3']);
  });
  it('一个旧节点只能被匹配一次', () => {
    const r = matchNodes(old, [{ text: '预算削减 30%' }, { text: '预算削减 30%' }]);
    expect(r.matches).toEqual(['d2', null]);
  });
});

describe('extractAnchorTurns', () => {
  it('兼容 anchorTurns / turns / sourceTurn，去重排序，过滤非整数', () => {
    expect(extractAnchorTurns({ anchorTurns: [3, 1, 3] })).toEqual([1, 3]);
    expect(extractAnchorTurns({ turns: ['t5', 2] })).toEqual([2, 5]);
    expect(extractAnchorTurns({ sourceTurn: 9 })).toEqual([9]);
    expect(extractAnchorTurns({ anchorTurns: ['x', null] })).toEqual([]);
    expect(extractAnchorTurns(null)).toEqual([]);
  });
});

describe('rewriteInsertWithIdentity', () => {
  const sql = `INSERT INTO mn_decisions
           (meeting_id, title, based_on_ids, source)
         VALUES ($1::uuid, $2, $3::uuid[], $4)`;
  it('新节点：只追加 anchor_turns 列', () => {
    const r = rewriteInsertWithIdentity(sql, [M1, 't', [], 'x'], { anchorTurns: [1, 2] });
    expect(r.sql).toMatch(/\(anchor_turns, meeting_id, title, based_on_ids, source\)/);
    expect(r.sql).toMatch(/VALUES \(\$5::int\[\], \$1::uuid/);
    expect(r.sql).not.toMatch(/ON CONFLICT/);
    expect(r.params).toEqual([M1, 't', [], 'x', [1, 2]]);
  });
  it('匹配到旧节点：带 id 的 upsert，复活 retracted，保留指定列', () => {
    const r = rewriteInsertWithIdentity(sql, [M1, 't', [], 'x'], {
      id: 'old-1', anchorTurns: [], preserveColumns: ['based_on_ids'],
    });
    expect(r.sql).toMatch(/\(id, anchor_turns, meeting_id/);
    expect(r.sql).toMatch(/VALUES \(\$6::uuid, \$5::int\[\], \$1::uuid/);
    expect(r.sql).toMatch(/ON CONFLICT \(id\) DO UPDATE SET/);
    expect(r.sql).toMatch(/title = EXCLUDED\.title/);
    expect(r.sql).not.toMatch(/based_on_ids = EXCLUDED/);
    expect(r.sql).toMatch(/node_status = 'active'/);
    expect(r.sql).toMatch(/retracted_at = NULL/);
    expect(r.sql).toMatch(/updated_at = NOW\(\)/);
    expect(r.params).toEqual([M1, 't', [], 'x', [], 'old-1']);
  });
  it('无法解析的 SQL 直接抛错', () => {
    expect(() => rewriteInsertWithIdentity('UPDATE x SET a=1', [], { anchorTurns: [] })).toThrow();
  });
});

/** 记录 decisions 表行的假库：支持 identity 加载 / upsert / retract */
function makeDecisionDb(seed: Array<{ id: string; title: string; source: string }>) {
  const decisions = seed.map((r) => ({ ...r, node_status: 'active', meeting_id: M1 }));
  let n = 0;
  const calls: string[] = [];
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    calls.push(sql);
    if (/^\s*SELECT[\s\S]*FROM mn_decisions/i.test(sql)) {
      const sources: string[] = params[1];
      return { rows: decisions.filter((d) => sources.includes(d.source)).map((d) => ({ id: d.id, text: d.title, anchor_turns: [] })) };
    }
    if (/^\s*INSERT INTO mn_decisions/i.test(sql)) {
      const idParam = /\(id, /.test(sql) ? params[params.length - 1] : null;
      const title = params[1];
      if (idParam) {
        const row = decisions.find((d) => d.id === idParam)!;
        Object.assign(row, { title, node_status: 'active' });
      } else {
        decisions.push({ id: `new-${++n}`, title, source: 'API Oneshot', node_status: 'active', meeting_id: M1 });
      }
      return { rows: [], rowCount: 1 };
    }
    if (/^\s*UPDATE mn_decisions\s+SET node_status = 'retracted'/i.test(sql)) {
      for (const d of decisions) if (params[0].includes(d.id)) d.node_status = 'retracted';
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  return { deps: { db: { query } } as any, decisions, calls };
}

describe('persistClaudeAxes · 决策重跑保持 UUID', () => {
  const root = (titles: string[]) => ({
    analysis: {},
    axes: { projects: { decisionChain: titles.map((t, i) => ({ id: `D${i + 1}`, title: t })) } },
  });

  it('不再 DELETE mn_decisions；同样内容重跑 3 次，UUID 不变、行数不变', async () => {
    const { deps, decisions, calls } = makeDecisionDb([]);
    await persistClaudeAxes(deps, M1, root(['先做华东试点', '预算削减 30%']), {});
    const ids1 = decisions.map((d) => d.id).sort();
    await persistClaudeAxes(deps, M1, root(['预算削减30%', '先做华东试点']), {});
    await persistClaudeAxes(deps, M1, root(['先做华东试点', '预算削减 30%']), {});
    expect(decisions.map((d) => d.id).sort()).toEqual(ids1);
    expect(decisions.every((d) => d.node_status === 'active')).toBe(true);
    expect(calls.some((s) => /DELETE FROM mn_decisions/i.test(s))).toBe(false);
  });

  it('本次没再出现的决策被标为 retracted；人工数据不参与', async () => {
    const { deps, decisions } = makeDecisionDb([
      { id: 'old-a', title: '先做华东试点', source: 'API Oneshot' },
      { id: 'old-b', title: '暂停海外招聘', source: 'API Oneshot' },
      { id: 'human-1', title: '暂停海外招聘', source: 'human_edit' },
    ]);
    await persistClaudeAxes(deps, M1, root(['先做华东试点']), {});
    expect(decisions.find((d) => d.id === 'old-a')!.node_status).toBe('active');
    expect(decisions.find((d) => d.id === 'old-b')!.node_status).toBe('retracted');
    expect(decisions.find((d) => d.id === 'human-1')!.node_status).toBe('active');
    expect(decisions).toHaveLength(3);
  });

  it('撤回节点时级联撤回 mn_relations 中以它为端点的边（G1.1）', async () => {
    const { deps, calls } = makeDecisionDb([
      { id: 'old-b', title: '暂停海外招聘', source: 'API Oneshot' },
    ]);
    await persistClaudeAxes(deps, M1, root(['先做华东试点']), {});
    const q = (deps.db.query as any).mock.calls.find((c: any) => /UPDATE mn_relations SET status = 'retracted'/.test(c[0]));
    expect(q, calls.join('\n')).toBeDefined();
    expect(q[1]).toEqual(['mn.decision', ['old-b']]);
  });
});

describe('读取路径过滤 retracted', () => {
  const NODE_TABLES = ['mn_commitments', 'mn_decisions', 'mn_assumptions', 'mn_open_questions', 'mn_risks', 'mn_judgments', 'mn_counterfactuals'];

  it('getMeetingAxes', async () => {
    const sqls: string[] = [];
    const deps: any = { db: { query: vi.fn(async (s: string) => { sqls.push(s); return { rows: [] }; }) } };
    const engine = Object.create(MeetingNotesEngine.prototype);
    engine.deps = deps;
    await engine.getMeetingAxes(M1);
    for (const t of NODE_TABLES) {
      const s = sqls.find((x) => new RegExp(`FROM ${t}\\b`).test(x));
      expect(s, t).toBeDefined();
      expect(s, t).toMatch(/node_status = 'active'/);
    }
  });

  it('composeAnalysisFromAxes', async () => {
    const sqls: string[] = [];
    const db: any = { query: vi.fn(async (s: string) => { sqls.push(s); return { rows: [], rowCount: 0 }; }) };
    await composeAnalysisFromAxes(db, M1).catch(() => undefined);
    for (const t of NODE_TABLES.filter((x) => x !== 'mn_judgments' || sqls.some((s) => /FROM mn_judgments/.test(s)))) {
      const s = sqls.find((x) => new RegExp(`FROM ${t}\\b`).test(x));
      if (!s) continue;
      expect(s, t).toMatch(/node_status = 'active'/);
    }
    expect(sqls.some((s) => /FROM mn_decisions/.test(s))).toBe(true);
  });
});

it('keeps the original commitment ID with its numbered work even when the turns are swapped', async () => {
  const { NODE_SPECS, NodeIdentityWriter } = await import(
    '../../../src/modules/meeting-notes/runs/nodeIdentity.js'
  );
  const db = {
    query: vi
      .fn()
      .mockResolvedValueOnce({
        rows: [
          { id: 'one', text: '山鹭工坊负责交付第1号展板', anchor_turns: [1] },
          { id: 'ten', text: '山鹭工坊负责交付第10号展板', anchor_turns: [10] },
        ],
      })
      .mockResolvedValue({ rows: [] }),
  };
  const writer = await NodeIdentityWriter.load(db, NODE_SPECS.commitments, M1, ['staged']);
  const put = (number: string, turn: number) => {
    const text = '山鹭工坊负责交付第' + number + '号展板';
    return writer.write('INSERT INTO mn_commitments (text) VALUES ($1)', [text], text, [turn], {
      assignId: true,
    });
  };
  expect(await put('11', 1)).not.toMatch(/^(one|ten)$/);
  expect(await put('１０', 1)).toBe('ten');
  expect(await put('01', 10)).toBe('one');
});
