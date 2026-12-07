/**
 * ADR-005 G4.3 · CEO 的 L4 改造（§9.2「各命名生成项」）
 *
 * - loadPromptCtx 额外读 L3 视图：v_decision_lineage / v_assumption_status / v_question_ledger /
 *   v_risk_heat / v_person_reliability / v_entity_dossier（scope 用 scope_ids &&，无 scope 按 workspace），
 *   决策 / 假设带短标签 MD01 / MA01，供 LLM 引用后由代码映射回 mn UUID
 * - renderL3Context：按 axis 只渲染该生成项需要的 L3 片段
 * - boardroom-promises：source_decision_ref → ceo_board_promises.source_decision_id = 真实 mn 决策 id，
 *   generated_run_id 记来源 run；ceo-decisions-capture：linked_mn_decision_ref → linked_mn_decision_id
 * - L4 dirty：节点类型 → 房间 → 生成项；relation.changed 传播结束时写 ceo_l4_dirty；
 *   生成项成功跑完后清掉本 axis 的 dirty（只清开跑前标的）
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { loadPromptCtx } from '../../src/modules/ceo/prompts/index.js';
import { renderL3Context, L3_CONTEXT_BY_AXIS } from '../../src/modules/ceo/prompts/l3Context.js';
import {
  roomsForNodeTypes,
  axesForNodeTypes,
  markCeoL4Dirty,
  clearCeoL4Dirty,
  listCeoL4Dirty,
} from '../../src/modules/ceo/l4/dirty.js';
import { handleCeoRun } from '../../src/modules/ceo/pipelines/runHandlers.js';
import { resolveDecisionRef } from '../../src/modules/ceo/prompts/l3Context.js';
import {
  CEO_RELATION_CHANGED_EVENT,
  handleRelationChangedForCeo,
  registerCeoRelationDirtySubscriber,
} from '../../src/modules/ceo/l4/subscriber.js';
import { emitRelationChanged } from '../../src/modules/meeting-notes/l3/propagation.js';
import { createOutboxEventBus } from '../../src/kernel/events/index.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const SCOPE = 'e4e4e4e4-e4e4-e4e4-e4e4-e4e4e4e4e4e4';
const D1 = 'd1000000-0000-0000-0000-000000000001';
const D2 = 'd2000000-0000-0000-0000-000000000002';
const A1 = 'a1000000-0000-0000-0000-000000000001';
const RUN = 'f0000000-0000-0000-0000-000000000001';
const BRIEF = 'b0000000-0000-0000-0000-000000000001';

type Responder = (sql: string, params: any[]) => { rows: any[]; rowCount?: number } | undefined;
function makeDb(respond: Responder = () => undefined) {
  const calls: Array<{ sql: string; params: any[] }> = [];
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    return respond(sql, params) ?? { rows: [], rowCount: 0 };
  });
  return { db: { query } as any, calls };
}

const decisionRows = [
  {
    id: D1, title: '华东区先做三城试点', meeting_id: 'm1', is_current: true, needs_review: true,
    review_reason: 'assumption_falsified', proposer_name: '陈汀', created_at: '2026-11-01T00:00:00Z',
  },
  {
    id: D2, title: '暂停美租续约谈判', meeting_id: 'm2', is_current: false, needs_review: false,
    review_reason: null, proposer_name: null, created_at: '2026-10-01T00:00:00Z',
  },
];

function l3Responder(sql: string): { rows: any[] } | undefined {
  if (/FROM\s+v_decision_lineage/.test(sql)) return { rows: decisionRows };
  if (/FROM\s+v_assumption_status/.test(sql))
    return { rows: [{ id: A1, text: '三城单房成本可降 15%', grade: 'C', state: 'falsified', affected: 2 }] };
  if (/FROM\s+v_question_ledger/.test(sql))
    return { rows: [{ id: 'q1', text: '退出窗口何时确认', status: 'chronic', times_raised: 4, owner_name: 'Wei' }] };
  if (/FROM\s+v_risk_heat/.test(sql))
    return { rows: [{ id: 'r1', text: '现金流承压', severity: 'high', heat: 4.5, trend: 'up', has_action: false }] };
  if (/FROM\s+v_person_reliability/.test(sql))
    return {
      rows: [{ name: '陈汀', commit_kept_rate: '0.667', assumption_hit_rate: null, counterfactual_accuracy: '1.000', sample_n: 9 }],
    };
  if (/FROM\s+v_entity_dossier/.test(sql))
    return { rows: [{ name: '美租', kind: 'product', total_mentions: 7, meetings: 3, latest_decision: D2 }] };
  return undefined;
}

afterEach(() => {
  delete process.env.MN_L3_CEO_DIRTY;
});

describe('loadPromptCtx · L3 视图', () => {
  it('有 scope 时 6 个 L3 视图都用 scope_ids && 过滤，决策 / 假设带 MD / MA 标签', async () => {
    const { db, calls } = makeDb(l3Responder);
    const ctx = await loadPromptCtx(db, { scopeId: SCOPE, runId: RUN, workspaceId: WS });
    for (const v of ['v_decision_lineage', 'v_assumption_status', 'v_question_ledger', 'v_risk_heat']) {
      const c = calls.find((x) => new RegExp(`FROM\\s+${v}`).test(x.sql));
      expect(c, v).toBeTruthy();
      expect(c!.sql).toMatch(/scope_ids\s*&&/);
      expect(c!.params).toContain(SCOPE);
    }
    expect(ctx.l3.decisions.map((d) => d.ref)).toEqual(['MD01', 'MD02']);
    expect(ctx.l3.decisions[0]).toMatchObject({ id: D1, needsReview: true, isCurrent: true });
    expect(ctx.l3.assumptions[0]).toMatchObject({ ref: 'MA01', id: A1, state: 'falsified' });
    expect(ctx.l3.questions[0]).toMatchObject({ status: 'chronic', timesRaised: 4 });
    expect(ctx.l3.risks[0]).toMatchObject({ heat: 4.5 });
    expect(ctx.l3.reliability[0]).toMatchObject({ name: '陈汀', commitKeptRate: 0.667, sampleN: 9 });
    expect(ctx.l3.entities[0]).toMatchObject({ name: '美租', totalMentions: 7 });
  });

  it('无 scope 时按 workspace 过滤；视图缺失（报错）时退化为空数组', async () => {
    const { db, calls } = makeDb((sql) => {
      if (/v_risk_heat/.test(sql)) throw new Error('relation "v_risk_heat" does not exist');
      return l3Responder(sql);
    });
    const ctx = await loadPromptCtx(db, { scopeId: null, runId: RUN, workspaceId: WS });
    const c = calls.find((x) => /FROM\s+v_decision_lineage/.test(x.sql))!;
    expect(c.sql).toMatch(/workspace_id/);
    expect(c.params).toContain(WS);
    expect(ctx.l3.risks).toEqual([]);
    expect(ctx.l3.decisions).toHaveLength(2);
  });
});

describe('renderL3Context', () => {
  it('按 axis 只渲染所需片段；决策带 [MDxx] 标签与 needs_review 标记', async () => {
    const { db } = makeDb(l3Responder);
    const ctx = await loadPromptCtx(db, { scopeId: SCOPE, runId: RUN, workspaceId: WS });
    const promises = renderL3Context(ctx, 'boardroom-promises');
    expect(promises).toContain('[MD01]');
    expect(promises).toContain('待复核');
    expect(promises).toContain('退出窗口何时确认');
    const balcony = renderL3Context(ctx, 'balcony-prompt');
    expect(balcony).toContain('陈汀');
    expect(balcony).not.toContain('[MD01]');
    expect(renderL3Context(ctx, 'unknown-axis')).toBe('');
    // 每个 CEO 命名生成项都配置了 L3 片段
    for (const axis of ['compass-stars', 'compass-echo', 'boardroom-concerns', 'situation-signal', 'war-room-formation', 'ceo-decisions-capture']) {
      expect(L3_CONTEXT_BY_AXIS[axis]?.length, axis).toBeGreaterThan(0);
    }
  });

  it('resolveDecisionRef：标签 → UUID；直接给 UUID 也认；未知返回 null', async () => {
    const { db } = makeDb(l3Responder);
    const ctx = await loadPromptCtx(db, { scopeId: SCOPE, runId: RUN, workspaceId: WS });
    expect(resolveDecisionRef(ctx, 'MD02')).toBe(D2);
    expect(resolveDecisionRef(ctx, '[MD01]')).toBe(D1);
    expect(resolveDecisionRef(ctx, D1)).toBe(D1);
    expect(resolveDecisionRef(ctx, 'MD09')).toBeNull();
    expect(resolveDecisionRef(ctx, null)).toBeNull();
  });
});

describe('L4 dirty · 节点类型 → 房间 → 生成项', () => {
  it('假设变化只影响 compass（+ panorama），风险影响 situation', () => {
    expect(roomsForNodeTypes(['mn.assumption']).sort()).toEqual(['compass', 'panorama']);
    const axes = axesForNodeTypes(['mn.assumption']);
    expect(axes).toContain('compass-echo');
    expect(axes).toContain('ceo-decisions-capture');
    expect(axes).toContain('panorama-aggregate');
    expect(axes).not.toContain('situation-signal');
    expect(axesForNodeTypes(['mn.risk'])).toContain('situation-signal');
    expect(axesForNodeTypes(['mn.question'])).toContain('boardroom-concerns');
    expect(axesForNodeTypes([])).toEqual([]);
  });

  it('markCeoL4Dirty：workspace 级 + 每个 scope 各一组，一条 upsert', async () => {
    const { db, calls } = makeDb((sql) => (/INSERT INTO ceo_l4_dirty/.test(sql) ? { rows: [], rowCount: 6 } : undefined));
    const res = await markCeoL4Dirty(db, {
      workspaceId: WS, scopeIds: [SCOPE], nodeTypes: ['mn.assumption'], cause: 'stage2',
    });
    expect(calls).toHaveLength(1);
    const { sql, params } = calls[0];
    expect(sql).toMatch(/INSERT INTO ceo_l4_dirty/);
    expect(sql).toMatch(/ON CONFLICT/);
    expect(params[0]).toBe(WS);
    // scope 列表含 null（workspace 级）与 SCOPE
    expect(params[1]).toEqual([null, SCOPE]);
    expect(params[2]).toContain('compass-echo');
    expect(params[4]).toBe('relation.changed:stage2');
    expect(res.axes).toContain('compass-echo');
    expect(res.rooms).toContain('compass');
  });

  it('没有相关节点类型时不写', async () => {
    const { db, calls } = makeDb();
    const res = await markCeoL4Dirty(db, { workspaceId: WS, scopeIds: [], nodeTypes: ['mn.meeting'], cause: 'x' });
    expect(calls).toHaveLength(0);
    expect(res.axes).toEqual([]);
  });

  it('clearCeoL4Dirty 只清开跑前标的 dirty；listCeoL4Dirty 只列未清的', async () => {
    const { db, calls } = makeDb();
    const t = new Date('2026-12-07T00:00:00Z');
    await clearCeoL4Dirty(db, { workspaceId: WS, scopeId: SCOPE, axis: 'compass-echo', runId: RUN, startedAt: t });
    expect(calls[0].sql).toMatch(/UPDATE ceo_l4_dirty/);
    expect(calls[0].sql).toMatch(/dirty_at\s*<=\s*\$5/);
    expect(calls[0].params).toEqual([WS, SCOPE, 'compass-echo', RUN, t.toISOString()]);
    await listCeoL4Dirty(db, { workspaceId: WS, scopeId: SCOPE });
    expect(calls[1].sql).toMatch(/cleared_at IS NULL OR dirty_at > cleared_at/);
  });
});

describe('CEO 批注层 · 真实 mn id', () => {
  const llmOut = (obj: unknown) => ({
    isAvailable: () => true,
    invoke: vi.fn(async () => ({ text: JSON.stringify(obj), tokensIn: 10, tokensOut: 10, model: 'm' })),
  });
  const soon = new Date(Date.now() + 20 * 86400e3).toISOString().slice(0, 10);
  const later = new Date(Date.now() + 100 * 86400e3);
  const laterStr = (later.getFullYear() > new Date().getFullYear() ? soon : later.toISOString().slice(0, 10));

  function respond(sql: string, params: any[]) {
    const r = l3Responder(sql);
    if (r) return r;
    if (/FROM ceo_briefs/.test(sql)) return { rows: [{ id: BRIEF, board_session: 'B#14', version: 2, toc: [], page_count: 10 }] };
    if (/INSERT INTO ceo_board_promises|INSERT INTO ceo_decisions/.test(sql)) return { rows: [{ id: `x-${params.length}` }] };
    return undefined;
  }

  it('boardroom-promises：source_decision_ref → source_decision_id（mn UUID）+ generated_run_id；成功后清本 axis dirty', async () => {
    const { db, calls } = makeDb(respond);
    const base = { what: '每月披露 3 个城市的单房成本与毛利率指标', owner: '陈汀', status: 'in_progress', linked_concern_topic: null, rationale: '董事反复追问三城试点的成本口径，需要以月度数据公开回应这一关切' };
    const llm = llmOut({
      promises: [
        { ...base, due_at: soon, source_decision_ref: 'MD01' },
        { ...base, due_at: laterStr, source_decision_ref: 'MD99' },
        { ...base, due_at: soon },
      ],
    });
    const res = await handleCeoRun({ db, llm } as any, {
      id: RUN, axis: 'boardroom-promises', scope_kind: 'project', scope_id: SCOPE, workspace_id: WS, metadata: {},
    } as any);
    expect(res.ok, res.error).toBe(true);
    const ins = calls.filter((c) => /INSERT INTO ceo_board_promises/.test(c.sql));
    expect(ins).toHaveLength(3);
    expect(ins[0].sql).toMatch(/generated_run_id/);
    expect(ins[0].params).toContain(D1);
    expect(ins[0].params).toContain(RUN);
    // 未知 / 缺失标签：保留旧的 generated:<run> 占位，不编造 id
    expect(ins[1].params).toContain(`generated:${RUN}`);
    expect(ins[2].params).toContain(`generated:${RUN}`);
    // prompt 里带了 L3 片段
    const prompt = (llm.invoke.mock.calls[0] as any)[0].prompt as string;
    expect(prompt).toContain('[MD01]');
    // 成功后清 dirty
    const clr = calls.find((c) => /UPDATE ceo_l4_dirty/.test(c.sql));
    expect(clr?.params[2]).toBe('boardroom-promises');
  });

  it('ceo-decisions-capture：linked_mn_decision_ref → linked_mn_decision_id', async () => {
    const { db, calls } = makeDb(respond);
    const today = new Date().toISOString().slice(0, 10);
    const d = {
      context: '三城试点成本超出预期，需要决定是否扩大到华东全部 8 个城市',
      options: ['扩大到 8 城', '维持 3 城试点'],
      chosen_option: '维持 3 城试点',
      rationale: '近 30 天 3 个城市的单房成本高于预算 12%，财务负责人反对扩张，因此先维持试点并按月复盘指标后再定',
      reversibility: 'one_way',
      confidence: 3,
      decided_on: today,
    };
    const llm = llmOut({
      decisions: [
        { ...d, title: '维持华东三城试点规模', linked_mn_decision_ref: 'MD01' },
        { ...d, title: '暂停美租续约谈判', linked_mn_decision_ref: null },
        { ...d, title: '新设城市经理周会制度' },
      ],
    });
    const res = await handleCeoRun({ db, llm } as any, {
      id: RUN, axis: 'ceo-decisions-capture', scope_kind: 'project', scope_id: SCOPE, workspace_id: WS, metadata: {},
    } as any);
    expect(res.ok, res.error).toBe(true);
    const ins = calls.filter((c) => /INSERT INTO ceo_decisions/.test(c.sql));
    expect(ins).toHaveLength(3);
    expect(ins[0].sql).toMatch(/linked_mn_decision_id/);
    expect(ins[0].params).toContain(D1);
    // 没给标签但标题与 mn 决策几乎一致 → 文本匹配兜底
    expect(ins[1].params).toContain(D2);
    // 都不沾边 → null
    expect(ins[2].params).not.toContain(D1);
    expect(ins[2].params).not.toContain(D2);
  });
});

describe('relation.changed → CEO L4 dirty（事件驱动解耦，ADR-006 P0.6）', () => {
  function fakeDb(rels: any[], scopes: string[]) {
    return makeDb((sql) => {
      if (sql.includes('ceo:l4-sub-load-relations')) return { rows: rels };
      if (sql.includes('ceo:l4-sub-load-scopes')) return { rows: scopes.map((scope_id) => ({ scope_id })) };
      return undefined;
    });
  }
  const rel = {
    id: 'r1', workspace_id: WS, src_type: 'mn.meeting', src_id: 'm1', dst_type: 'mn.risk', dst_id: 'r-1',
    rel: 'same_as', meeting_id: 'm1', status: 'active',
  };

  it('通过 eventBus 发布 mn.relation.changed 后，CEO 订阅者按节点类型写 ceo_l4_dirty（scope + workspace 级）', async () => {
    const { db, calls } = fakeDb([rel], [SCOPE]);
    const bus = createOutboxEventBus({ pool: null, consumerPrefix: 'ceo-test' });
    registerCeoRelationDirtySubscriber({ db, eventBus: bus });
    // 重复注册应幂等
    registerCeoRelationDirtySubscriber({ db, eventBus: bus });

    await emitRelationChanged(
      { eventBus: bus as any },
      { workspaceId: WS, relationIds: ['r1'], cause: 'stage2' },
    );
    await new Promise((r) => setTimeout(r, 20));

    const dirtyCalls = calls.filter((x) => /INSERT INTO ceo_l4_dirty/.test(x.sql));
    expect(dirtyCalls).toHaveLength(1);
    expect(dirtyCalls[0].params[1]).toEqual([null, SCOPE]);
    expect(dirtyCalls[0].params[2]).toContain('situation-signal');
    expect(CEO_RELATION_CHANGED_EVENT).toBe('mn.relation.changed');
    await bus.stop();
  });

  it('MN_L3_CEO_DIRTY=0 关闭；ceo 表缺失时容错返回 error 不抛出', async () => {
    process.env.MN_L3_CEO_DIRTY = '0';
    const a = fakeDb([rel], [SCOPE]);
    const disabled = await handleRelationChangedForCeo(a.db, {
      workspaceId: WS,
      relationIds: ['r1'],
      cause: 'stage2',
    });
    expect(disabled).toBeNull();
    expect(a.calls.some((x) => /ceo_l4_dirty/.test(x.sql))).toBe(false);
    delete process.env.MN_L3_CEO_DIRTY;

    const b = makeDb((sql) => {
      if (/ceo_l4_dirty/.test(sql)) throw new Error('relation "ceo_l4_dirty" does not exist');
      if (sql.includes('ceo:l4-sub-load-relations')) return { rows: [rel] };
      if (sql.includes('ceo:l4-sub-load-scopes')) return { rows: [{ scope_id: SCOPE }] };
      return undefined;
    });
    const out = await handleRelationChangedForCeo(b.db, {
      workspaceId: WS,
      relationIds: ['r1'],
      cause: 'stage2',
    });
    expect(out?.error).toMatch(/ceo_l4_dirty/);
    expect(out?.rows).toBe(0);
  });
});
