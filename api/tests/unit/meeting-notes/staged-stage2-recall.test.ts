/**
 * ADR-005 G2.1 · Stage 2 候选召回
 *
 * - 召回池（SQL）：同一 workspace（必须）+ meeting_date < 本场 + 时间窗 + node_status='active'
 *   + 每类节点的"未关闭"条件；不含本场。
 * - 打分（代码）：人物重叠 / 主体重叠（about 边或文本提到注册表主体）/ 文本或 embedding 相似度
 *   至少命中一项才进候选；scope 只加权，不能单独让候选入选；按类别 top-K + 总上限。
 * - 输出带 H01… 短标签，供 Stage 2 判定 prompt 使用。
 */
import { describe, it, expect, vi } from 'vitest';
import {
  RECALL_KINDS,
  DEFAULT_RECALL_OPTIONS,
  recallOptionsFromEnv,
  buildRecallAnchor,
  scoreCandidate,
  selectCandidates,
  loadRecallPool,
  recallCandidates,
  type RecallAnchor,
  type RecallCandidate,
} from '../../../src/modules/meeting-notes/runs/staged/stage2Recall.js';

const M = '11111111-1111-1111-1111-111111111111';
const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const DATE = '2026-05-01T00:00:00.000Z';
const P1 = 'p0000000-0000-0000-0000-000000000001';
const P2 = 'p0000000-0000-0000-0000-000000000002';
const E1 = 'e0000000-0000-0000-0000-000000000001';
const S1 = 's0000000-0000-0000-0000-000000000001';

function anchor(over: Partial<RecallAnchor> = {}): RecallAnchor {
  return {
    meetingId: M,
    workspaceId: WS,
    meetingDate: DATE,
    personIds: [P1],
    rawNames: ['老周'],
    entityIds: [E1],
    entityNames: ['星河项目'],
    scopeIds: [S1],
    texts: ['下季度把华东渠道的返点比例降到 3%', '王总负责梳理渠道合同'],
    ...over,
  };
}

function cand(over: Partial<RecallCandidate> = {}): RecallCandidate {
  return {
    kind: 'commitment',
    nodeType: 'mn.commitment',
    id: 'c-x',
    text: '无关内容',
    meetingId: 'm-old',
    meetingDate: '2026-04-01T00:00:00.000Z',
    personIds: [],
    rawNames: [],
    entityIds: [],
    scopeIds: [],
    extra: {},
    ...over,
  };
}

describe('recallOptionsFromEnv', () => {
  it('默认值 + 环境变量覆盖，非法值回退默认', () => {
    expect(recallOptionsFromEnv({})).toEqual(DEFAULT_RECALL_OPTIONS);
    const o = recallOptionsFromEnv({
      MN_STAGED_RECALL_WINDOW_DAYS: '30',
      MN_STAGED_RECALL_PER_KIND: '3',
      MN_STAGED_RECALL_TOTAL: 'abc',
    });
    expect(o.windowDays).toBe(30);
    expect(o.perKind).toBe(3);
    expect(o.total).toBe(DEFAULT_RECALL_OPTIONS.total);
  });
});

describe('buildRecallAnchor', () => {
  it('从已解析骨架 + Stage 0 汇总人物、未解析人名、主体与文本', () => {
    const resolved: any = {
      skeleton: {
        decisions: [{ localId: 'D01', title: '返点降到 3%', proposer: { name: '王总', refId: 'P:01', personId: P1 }, anchorTurns: [1] }],
        commitments: [{ localId: 'C01', text: '梳理渠道合同', owner: { name: '老周', refId: null, personId: null }, anchorTurns: [2] }],
        assumptions: [{ localId: 'A01', text: '渠道商接受降点', anchorTurns: [3] }],
        openQuestions: [{ localId: 'Q01', text: '华南是否同步', owner: null, anchorTurns: [4] }],
        risks: [{ localId: 'R01', text: '渠道流失', about: [{ name: '星河项目', refId: 'E:01', entityId: E1 }], anchorTurns: [5] }],
        claims: [{ localId: 'K01', text: '一句观点', speaker: { name: '李四', refId: null, personId: P2 }, anchorTurns: [6] }],
        relations: [],
      },
      unresolvedPeople: ['老周'],
      entityRefs: { 'E:01': E1 },
      stats: {},
    };
    const stage0: any = {
      speakers: [{ key: 'p1', label: '王总', personId: P1 }, { key: 'p2', label: '某人', personId: null }],
      entities: [{ ref: 'E:01', id: E1, name: '星河项目', aliases: ['星河'] }],
      people: [],
      refMap: { people: { 'P:01': P1 }, entities: { 'E:01': E1 } },
    };
    const a = buildRecallAnchor({ meetingId: M, workspaceId: WS, meetingDate: DATE, scopeIds: [S1], resolved, stage0 });
    expect(a.personIds.sort()).toEqual([P1, P2].sort());
    expect(a.rawNames).toEqual(['老周']);
    expect(a.entityIds).toEqual([E1]);
    expect(a.entityNames).toEqual(expect.arrayContaining(['星河项目', '星河']));
    expect(a.texts).toEqual(expect.arrayContaining(['返点降到 3%', '梳理渠道合同', '渠道商接受降点', '华南是否同步', '渠道流失']));
    expect(a.scopeIds).toEqual([S1]);
  });
});

describe('scoreCandidate', () => {
  const opts = DEFAULT_RECALL_OPTIONS;

  it('人物重叠即可入选', () => {
    const s = scoreCandidate(anchor(), cand({ personIds: [P1] }), opts);
    expect(s.eligible).toBe(true);
    expect(s.reasons).toContain('person');
  });

  it('未解析人名按归一化后的原名匹配', () => {
    const s = scoreCandidate(anchor(), cand({ rawNames: [' 老周 '] }), opts);
    expect(s.eligible).toBe(true);
    expect(s.reasons).toContain('person');
  });

  it('主体重叠：about 边或文本里提到注册表主体', () => {
    expect(scoreCandidate(anchor(), cand({ entityIds: [E1] }), opts).reasons).toContain('entity');
    const byText = scoreCandidate(anchor(), cand({ text: '星河项目二期交付延后' }), opts);
    expect(byText.eligible).toBe(true);
    expect(byText.reasons).toContain('entity');
  });

  it('文本相似度达到门槛即入选', () => {
    const s = scoreCandidate(anchor(), cand({ text: '华东渠道返点比例降到3%' }), opts);
    expect(s.eligible).toBe(true);
    expect(s.reasons).toContain('text');
  });

  it('embedding 余弦相似度达到门槛即入选（双方都有向量时）', () => {
    const s = scoreCandidate(
      anchor({ embeddings: [[1, 0, 0]] }),
      cand({ embedding: [0.99, 0.05, 0] }),
      opts,
    );
    expect(s.eligible).toBe(true);
    expect(s.reasons).toContain('embedding');
  });

  it('scope 只加权：只有 scope 相同的候选不入选，但同等条件下分数更高', () => {
    const scopeOnly = scoreCandidate(anchor(), cand({ scopeIds: [S1] }), opts);
    expect(scopeOnly.eligible).toBe(false);
    const a = scoreCandidate(anchor(), cand({ personIds: [P1] }), opts);
    const b = scoreCandidate(anchor(), cand({ personIds: [P1], scopeIds: [S1] }), opts);
    expect(b.score).toBeGreaterThan(a.score);
    expect(b.reasons).toContain('scope');
  });

  it('越近的会议分数越高', () => {
    const near = scoreCandidate(anchor(), cand({ personIds: [P1], meetingDate: '2026-04-28T00:00:00Z' }), opts);
    const far = scoreCandidate(anchor(), cand({ personIds: [P1], meetingDate: '2026-01-01T00:00:00Z' }), opts);
    expect(near.score).toBeGreaterThan(far.score);
  });

  it('防御：日期不早于本场 / 跨 workspace 的候选一律不入选', () => {
    expect(scoreCandidate(anchor(), cand({ personIds: [P1], meetingDate: DATE }), opts).eligible).toBe(false);
    expect(scoreCandidate(anchor(), cand({ personIds: [P1], meetingId: M }), opts).eligible).toBe(false);
    expect(scoreCandidate(anchor(), cand({ personIds: [P1], workspaceId: 'other' }), opts).eligible).toBe(false);
  });
});

describe('selectCandidates', () => {
  it('每类 top-K + 总上限，标签 H01… 按类别顺序、类内时间升序编号', () => {
    const pool: RecallCandidate[] = [];
    for (let i = 0; i < 5; i++) {
      const topic = ['预算复核', '招聘计划', '供应商切换', '季度路演', '合同续签'][i];
      pool.push(cand({ id: `c${i}`, text: topic, personIds: [P1], meetingDate: `2026-04-0${i + 1}T00:00:00Z` }));
    }
    pool.push(cand({ kind: 'decision', nodeType: 'mn.decision', id: 'd1', personIds: [P1] }));
    pool.push(cand({ kind: 'decision', nodeType: 'mn.decision', id: 'd-noise' }));
    const sel = selectCandidates(anchor(), pool, { ...DEFAULT_RECALL_OPTIONS, perKind: 3, total: 10 });
    // 承诺只取最近 3 条（越近分越高），决策只取有信号的 1 条
    expect(sel.filter((c) => c.kind === 'commitment').map((c) => c.id)).toEqual(['c2', 'c3', 'c4']);
    expect(sel.find((c) => c.id === 'd-noise')).toBeUndefined();
    // 类别顺序遵循 RECALL_KINDS
    const order = sel.map((c) => RECALL_KINDS.indexOf(c.kind));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(sel.map((c) => c.label)).toEqual(['H01', 'H02', 'H03', 'H04']);
    expect(sel[0].score).toBeGreaterThan(0);
  });

  it('同类近乎重复的文本只保留一条（分数高者，平分取较近的会议）', () => {
    const pool = [
      cand({ id: 'old', text: '与戴维沟通合资公司支持与贝壳占股结构', personIds: [P1], meetingDate: '2026-03-01T00:00:00Z' }),
      cand({ id: 'new', text: '与戴维沟通合资公司支持与贝壳占股结构。', personIds: [P1], meetingDate: '2026-04-01T00:00:00Z' }),
      cand({ kind: 'decision', nodeType: 'mn.decision', id: 'dd', text: '与戴维沟通合资公司支持与贝壳占股结构', personIds: [P1] }),
    ];
    const sel = selectCandidates(anchor(), pool, DEFAULT_RECALL_OPTIONS);
    expect(sel.map((c) => c.id)).toEqual(['new', 'dd']);
  });

  it('总上限按分数截断', () => {
    const pool = [
      cand({ id: 'weak', personIds: [P1], meetingDate: '2026-01-05T00:00:00Z' }),
      cand({ kind: 'decision', nodeType: 'mn.decision', id: 'strong', personIds: [P1], entityIds: [E1], scopeIds: [S1] }),
    ];
    const sel = selectCandidates(anchor(), pool, { ...DEFAULT_RECALL_OPTIONS, total: 1 });
    expect(sel.map((c) => c.id)).toEqual(['strong']);
    expect(sel[0].label).toBe('H01');
  });
});

// ---------- SQL ----------

function poolDb(rowsByTable: Record<string, any[]>, failTables: string[] = []) {
  const calls: Array<{ sql: string; params: any[] }> = [];
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    if (/FROM v_mn_meeting\s+WHERE id/i.test(sql)) return { rows: [{ meeting_date: DATE, workspace_id: WS }] };
    if (/^\s*SELECT DISTINCT scope_id FROM mn_scope_members/i.test(sql)) return { rows: [{ scope_id: S1 }] };
    for (const [table, rows] of Object.entries(rowsByTable)) {
      if (new RegExp(`FROM ${table} n`).test(sql)) {
        if (failTables.includes(table)) throw new Error('relation does not exist');
        return { rows };
      }
    }
    for (const t of failTables) if (new RegExp(`FROM ${t} n`).test(sql)) throw new Error('boom');
    return { rows: [] };
  });
  return { db: { query } as any, calls };
}

describe('loadRecallPool', () => {
  it('每类节点一条查询：workspace 必须、日期早于本场、时间窗、只看 active、排除本场', async () => {
    const { db, calls } = poolDb({});
    await loadRecallPool(db, anchor(), DEFAULT_RECALL_OPTIONS);
    const tables = ['mn_commitments', 'mn_decisions', 'mn_assumptions', 'mn_open_questions', 'mn_judgments', 'mn_counterfactuals'];
    for (const t of tables) {
      const c = calls.find((x) => new RegExp(`FROM ${t} n`).test(x.sql));
      expect(c, t).toBeDefined();
      expect(c!.sql).toMatch(/n\.workspace_id\s*=\s*\$1::uuid/);
      expect(c!.sql).toMatch(/m\.meeting_date\s*<\s*\$2::timestamptz/);
      expect(c!.sql).toMatch(/make_interval\(days\s*=>\s*\$3/);
      expect(c!.sql).toMatch(/m\.id\s*<>\s*\$4/);
      expect(c!.sql).toMatch(/node_status/);
      expect(c!.sql).toMatch(/LIMIT \$5/);
      expect(c!.params).toEqual([WS, DATE, DEFAULT_RECALL_OPTIONS.windowDays, M, DEFAULT_RECALL_OPTIONS.poolPerKind]);
    }
    // 未关闭条件
    expect(calls.find((x) => /FROM mn_commitments n/.test(x.sql))!.sql).toMatch(/'done'/);
    expect(calls.find((x) => /FROM mn_decisions n/.test(x.sql))!.sql).toMatch(/superseded_by_id IS NULL/);
    expect(calls.find((x) => /FROM mn_assumptions n/.test(x.sql))!.sql).toMatch(/'confirmed'/);
    expect(calls.find((x) => /FROM mn_open_questions n/.test(x.sql))!.sql).toMatch(/'resolved'/);
    expect(calls.find((x) => /FROM mn_counterfactuals n/.test(x.sql))!.sql).toMatch(/'invalidated'/);
  });

  it('行映射：人物 / 原名 / 主体 / scope（会议 scope + 节点 scope_id）/ embedding 解析', async () => {
    const { db } = poolDb({
      mn_decisions: [{
        id: 'd1', text: '返点降到 3%', meeting_id: 'm-old', meeting_date: '2026-04-01T00:00:00Z',
        person_id: P1, raw_name: '王总', node_scope_id: 's-node', scope_ids: [S1],
        entity_ids: [E1], embedding: '[0.1,0.2,0.3]', extra: { rationale: 'r' },
      }],
    });
    const pool = await loadRecallPool(db, anchor(), DEFAULT_RECALL_OPTIONS);
    const d = pool.find((c) => c.id === 'd1')!;
    expect(d.kind).toBe('decision');
    expect(d.nodeType).toBe('mn.decision');
    expect(d.personIds).toEqual([P1]);
    expect(d.rawNames).toEqual(['王总']);
    expect(d.entityIds).toEqual([E1]);
    expect(d.scopeIds.sort()).toEqual([S1, 's-node'].sort());
    expect(d.embedding).toEqual([0.1, 0.2, 0.3]);
    expect(d.meetingDate).toBe('2026-04-01T00:00:00.000Z');
    expect(d.extra).toEqual({ rationale: 'r' });
  });

  it('某类查询失败不影响其它类别，错误记录在 errors', async () => {
    const { db } = poolDb({ mn_commitments: [{ id: 'c1', text: 't', meeting_id: 'm', meeting_date: '2026-04-01', person_id: P1 }] }, ['mn_judgments']);
    const errors: string[] = [];
    const pool = await loadRecallPool(db, anchor(), DEFAULT_RECALL_OPTIONS, errors);
    expect(pool.map((c) => c.id)).toEqual(['c1']);
    expect(errors.join()).toMatch(/judgment/);
  });
});

describe('recallCandidates', () => {
  const resolved: any = {
    skeleton: {
      decisions: [{ localId: 'D01', title: '返点降到 3%', proposer: { name: '王总', refId: 'P:01', personId: P1 }, anchorTurns: [1] }],
      commitments: [], assumptions: [], openQuestions: [], risks: [], claims: [], relations: [],
    },
    unresolvedPeople: [], entityRefs: {}, stats: {},
  };
  const stage0: any = { speakers: [], entities: [], people: [], refMap: { people: {}, entities: {} } };

  it('读取本场日期 / workspace / scope，召回并打标签，统计每类池大小与入选数', async () => {
    const { db, calls } = poolDb({
      mn_commitments: [
        { id: 'c1', text: '梳理合同', meeting_id: 'm1', meeting_date: '2026-04-01T00:00:00Z', person_id: P1 },
        { id: 'c2', text: '无关', meeting_id: 'm1', meeting_date: '2026-04-01T00:00:00Z', person_id: P2 },
      ],
    });
    const r = await recallCandidates({ db } as any, { meetingId: M, resolved, stage0 });
    expect(r.skipped).toBeNull();
    expect(r.anchor.workspaceId).toBe(WS);
    expect(r.anchor.scopeIds).toEqual([S1]);
    expect(r.candidates.map((c) => [c.label, c.id])).toEqual([['H01', 'c1']]);
    expect(r.stats.pool.commitment).toBe(2);
    expect(r.stats.selected.commitment).toBe(1);
    expect(calls.some((c) => /FROM mn_commitments n/.test(c.sql))).toBe(true);
  });

  it('本场没有日期或 workspace 时跳过召回（不查节点表）', async () => {
    const query = vi.fn(async (sql: string) => {
      if (/FROM v_mn_meeting/i.test(sql)) return { rows: [{ meeting_date: null, workspace_id: WS }] };
      return { rows: [] };
    });
    const r = await recallCandidates({ db: { query } } as any, { meetingId: M, resolved, stage0 });
    expect(r.skipped).toMatch(/meeting_date/);
    expect(r.candidates).toEqual([]);
    expect(query.mock.calls.some((c) => /FROM mn_\w+ n\b/.test(String(c[0])))).toBe(false);
  });

  it('池中有向量时才调用 embedding；embedding 失败不影响召回', async () => {
    const { db } = poolDb({
      mn_decisions: [{ id: 'd1', text: '完全不同的话题', meeting_id: 'm1', meeting_date: '2026-04-01T00:00:00Z', embedding: '[1,0]' }],
    });
    const embedBatch = vi.fn(async () => [[1, 0]]);
    const r = await recallCandidates({ db, embedding: { embedBatch } } as any, { meetingId: M, resolved, stage0 });
    expect(embedBatch).toHaveBeenCalledTimes(1);
    expect(r.candidates.map((c) => c.id)).toEqual(['d1']);
    expect(r.candidates[0].reasons).toContain('embedding');

    const { db: db2 } = poolDb({ mn_decisions: [{ id: 'd1', text: '完全不同的话题', meeting_id: 'm1', meeting_date: '2026-04-01T00:00:00Z', embedding: '[1,0]' }] });
    const failing = vi.fn(async () => { throw new Error('quota'); });
    const r2 = await recallCandidates({ db: db2, embedding: { embedBatch: failing } } as any, { meetingId: M, resolved, stage0 });
    expect(r2.candidates).toEqual([]);
    expect(r2.stats.errors.join()).toMatch(/quota/);

    const { db: db3 } = poolDb({ mn_commitments: [{ id: 'c1', text: 'x', meeting_id: 'm1', meeting_date: '2026-04-01T00:00:00Z', person_id: P1 }] });
    const unused = vi.fn(async () => [[1, 0]]);
    await recallCandidates({ db: db3, embedding: { embedBatch: unused } } as any, { meetingId: M, resolved, stage0 });
    expect(unused).not.toHaveBeenCalled();
  });
});

it('无 Scope、无新节点的纯汇报仍用本场发言找回原承诺，原话不进入向量输入', () => {
  const a = buildRecallAnchor({
    meetingId: M,
    workspaceId: WS,
    meetingDate: DATE,
    scopeIds: [],
    resolved: {
      skeleton: {
        decisions: [],
        commitments: [],
        assumptions: [],
        openQuestions: [],
        risks: [],
        claims: [],
        relations: [],
      },
    } as never,
    stage0: { speakers: [], entities: [], turns: [{ text: '南区验收报告已经提交' }] } as never,
  });
  expect(a.texts).toEqual([]);
  const found = selectCandidates(
    a,
    [cand({ text: '提交南区验收报告' }), cand({ id: 'b', text: '采购设备' })],
    DEFAULT_RECALL_OPTIONS,
  );
  expect(found.map((x) => x.id)).toEqual(['c-x']);
});

it('混合例会也召回旧承诺，预算外存在相同交付时标记歧义', () => {
  const a = buildRecallAnchor({
    meetingId: M,
    workspaceId: WS,
    meetingDate: DATE,
    scopeIds: [],
    resolved: {
      skeleton: {
        decisions: [],
        commitments: [{ text: '明天准备发票' }],
        assumptions: [],
        openQuestions: [],
        risks: [],
        claims: [],
      },
    } as never,
    stage0: { speakers: [], entities: [], turns: [{ text: '验收报告已经提交' }] } as never,
  });
  const rows = selectCandidates(
    a,
    ['a', 'b'].map((id) => cand({ id, text: '验收报告已经提交' })),
    { ...DEFAULT_RECALL_OPTIONS, perKind: 1 },
  );
  expect(rows).toMatchObject([{ ambiguous: true }]);
});
