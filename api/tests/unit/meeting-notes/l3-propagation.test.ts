/**
 * ADR-005 G3.2 · relation.changed 传播（§7.3）
 *
 * - propagateRelationChange：加载变化的边 → 刷新两端节点的派生字段 →
 *   证伪的假设 / 被推翻（或待复核）的依赖决策 → 决策 needs_review（L3 规则边，可传递，有深度上限）→
 *   威胁这些决策 / 假设的风险重算热度 → 标记相关 scope dirty（mn_scopes.dirty_at）
 * - 原因消失时，规则边标 retracted；human 边不动（upsertRelation 自带保护）
 * - emitRelationChanged / registerRelationPropagation：经 eventBus 'mn.relation.changed' 触发，
 *   每个 eventBus 只注册一次；MN_L3_PROPAGATION=0 关闭；完成后发 'mn.scope.dirty'
 * - 接入点：stagedRunner（Stage 1.5 / 2 之后）、复核 confirm / reject
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import {
  RELATION_CHANGED_EVENT,
  SCOPE_DIRTY_EVENT,
  propagateRelationChange,
  emitRelationChanged,
  registerRelationPropagation,
} from '../../../src/modules/meeting-notes/l3/propagation.js';
import { DERIVED_RULES } from '../../../src/modules/meeting-notes/l3/derivedRefresher.js';
import { confirmRelation, rejectRelation } from '../../../src/modules/meeting-notes/review/relationReviewService.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const M = '11111111-1111-1111-1111-111111111111';
const A1 = 'a1000000-0000-0000-0000-000000000001';
const D1 = 'd1000000-0000-0000-0000-000000000001';
const D2 = 'd2000000-0000-0000-0000-000000000002';
const D3 = 'd3000000-0000-0000-0000-000000000003';
const K1 = 'c1000000-0000-0000-0000-000000000001';
const S1 = '51000000-0000-0000-0000-000000000001';

interface World {
  relations?: any[];
  underpinned?: Record<string, string[]>; // assumption → decisions
  dependents?: Record<string, string[]>; // decision → decisions that depend on it (based_on)
  causes?: Record<string, Array<{ cause_type: string; cause_id: string; reason: string }>>; // decision → causes
  existing?: any[]; // existing rule needs_review edges
  threatRisks?: string[];
  nodeMeetings?: Array<{ mid: string | null; sid: string | null }>;
  scopes?: string[];
}

function fakeDb(w: World) {
  const calls: Array<{ sql: string; params: any[] }> = [];
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    if (sql.includes('l3:load-relations')) return { rows: w.relations ?? [] };
    if (sql.includes('l3:underpinned')) {
      const ids: string[] = params[0];
      return { rows: ids.flatMap((a) => (w.underpinned?.[a] ?? []).map((d) => ({ decision_id: d }))) };
    }
    if (sql.includes('l3:dependents')) {
      const ids: string[] = params[0];
      return { rows: ids.flatMap((d) => (w.dependents?.[d] ?? []).map((x) => ({ decision_id: x }))) };
    }
    if (sql.includes('l3:review-causes')) {
      const ids: string[] = params[0];
      return {
        rows: ids.flatMap((d) => (w.causes?.[d] ?? []).map((c) => ({ decision_id: d, workspace_id: WS, ...c }))),
      };
    }
    if (sql.includes('l3:existing-review')) {
      const ids: string[] = params[0];
      return { rows: (w.existing ?? []).filter((e) => ids.includes(e.dst_id)) };
    }
    if (sql.includes('l3:retract-review')) return { rows: [], rowCount: params[0].length };
    if (sql.includes('l3:threat-risks')) return { rows: (w.threatRisks ?? []).map((id) => ({ risk_id: id })) };
    if (sql.includes('l3:node-meetings')) return { rows: w.nodeMeetings ?? [] };
    if (sql.includes('l3:mark-dirty')) return { rows: (w.scopes ?? []).map((id) => ({ id })) };
    if (/INSERT INTO mn_relations/.test(sql)) return { rows: [{ id: `rel-${calls.length}` }] };
    return { rows: [], rowCount: 1 };
  });
  return { db: { query } as any, calls };
}

const falsifyEdge = {
  id: 'r-f', workspace_id: WS, src_type: 'mn.meeting', src_id: M, dst_type: 'mn.assumption', dst_id: A1,
  rel: 'falsifies', meeting_id: M, status: 'active',
};

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.MN_L3_PROPAGATION;
});

describe('propagateRelationChange', () => {
  it('按 relationIds / meetingIds 加载边（含 retracted），刷新两端节点的派生字段', async () => {
    const { db, calls } = fakeDb({ relations: [falsifyEdge] });
    const out = await propagateRelationChange(db, { relationIds: ['r-f'], meetingIds: [M], cause: 'test' });
    const load = calls.find((c) => c.sql.includes('l3:load-relations'))!;
    expect(load.params[0]).toEqual(['r-f']);
    expect(load.params[1]).toEqual([M]);
    expect(load.sql).not.toMatch(/status\s*=\s*'active'/);
    expect(calls.some((c) => c.sql === DERIVED_RULES['mn.assumption'].sql && c.params[0].includes(A1))).toBe(true);
    expect(out.relations).toBe(1);
  });

  it('没有边时什么都不做', async () => {
    const { db, calls } = fakeDb({ relations: [] });
    const out = await propagateRelationChange(db, { meetingIds: [M], cause: 'test' });
    expect(out.relations).toBe(0);
    expect(calls.length).toBe(1);
  });

  it('假设证伪 → 被支撑的决策写 needs_review 规则边 → 依赖它的决策传递 needs_review', async () => {
    const { db, calls } = fakeDb({
      relations: [falsifyEdge],
      underpinned: { [A1]: [D1] },
      dependents: { [D1]: [D2] },
      causes: {
        [D1]: [{ cause_type: 'mn.assumption', cause_id: A1, reason: 'assumption_falsified' }],
        [D2]: [{ cause_type: 'mn.decision', cause_id: D1, reason: 'dependency_needs_review' }],
      },
    });
    const out = await propagateRelationChange(db, { relationIds: ['r-f'], cause: 'test' });
    const ins = calls.filter((c) => /INSERT INTO mn_relations/.test(c.sql));
    expect(ins).toHaveLength(2);
    // upsertRelation 参数：ws, srcType, srcId, dstType, dstId, rel, layer, meetingId, ..., attrs(10), conf, createdBy(12), status(13)
    expect(ins[0].params.slice(0, 8)).toEqual([WS, 'mn.assumption', A1, 'mn.decision', D1, 'needs_review', 'L3', null]);
    expect(ins[0].params[12]).toBe('rule');
    expect(ins[0].params[13]).toBe('active');
    expect(JSON.parse(ins[0].params[10])).toMatchObject({ reason: 'assumption_falsified', depth: 1 });
    expect(ins[1].params.slice(0, 6)).toEqual([WS, 'mn.decision', D1, 'mn.decision', D2, 'needs_review']);
    expect(JSON.parse(ins[1].params[10])).toMatchObject({ reason: 'dependency_needs_review', depth: 2 });
    expect(out.reviewDecisions).toEqual([D1, D2]);
    expect(out.needsReview).toMatchObject({ written: 2, retracted: 0 });
    // 第 2 层的原因在第 1 层写完边之后才查询（上游先同步）
    const idxIns0 = calls.indexOf(ins[0]);
    const idxCauseD2 = calls.findIndex((c) => c.sql.includes('l3:review-causes') && c.params[0].includes(D2));
    expect(idxCauseD2).toBeGreaterThan(idxIns0);
  });

  it('原因消失（证伪被驳回）→ 旧规则边 retracted；仍成立的不动', async () => {
    const { db, calls } = fakeDb({
      relations: [{ ...falsifyEdge, status: 'rejected' }],
      underpinned: { [A1]: [D1] },
      causes: { [D1]: [] },
      existing: [{ id: 'nr-old', src_type: 'mn.assumption', src_id: A1, dst_id: D1 }],
    });
    const out = await propagateRelationChange(db, { relationIds: ['r-f'], cause: 'review' });
    const ret = calls.find((c) => c.sql.includes('l3:retract-review'))!;
    expect(ret.params[0]).toEqual(['nr-old']);
    expect(ret.sql).toMatch(/created_by = 'rule'/);
    expect(out.needsReview).toMatchObject({ written: 0, retracted: 1 });
    expect(calls.some((c) => /INSERT INTO mn_relations/.test(c.sql))).toBe(false);
  });

  it('被推翻的决策（supersedes）→ 依赖它的决策 needs_review；传递有深度上限', async () => {
    const sup = { ...falsifyEdge, id: 'r-s', src_type: 'mn.decision', src_id: D3, dst_type: 'mn.decision', dst_id: D1, rel: 'supersedes' };
    const { db } = fakeDb({
      relations: [sup],
      dependents: { [D1]: [D2], [D2]: [K1] },
      causes: {
        [D2]: [{ cause_type: 'mn.decision', cause_id: D1, reason: 'dependency_superseded' }],
      },
    });
    const out = await propagateRelationChange(db, { relationIds: ['r-s'], cause: 'test' }, { maxDepth: 2 });
    // 第 1 层：D3、D1（边的两端），第 2 层：D2；K1 在第 3 层，被深度上限截掉
    expect(out.reviewDecisions).toEqual([D3, D1, D2]);
    expect(out.truncated).toBe(true);
  });

  it('威胁待复核决策 / 被证伪假设的风险重算热度', async () => {
    const { db, calls } = fakeDb({
      relations: [falsifyEdge],
      underpinned: { [A1]: [D1] },
      causes: { [D1]: [{ cause_type: 'mn.assumption', cause_id: A1, reason: 'assumption_falsified' }] },
      threatRisks: ['k-risk-1'],
    });
    const out = await propagateRelationChange(db, { relationIds: ['r-f'], cause: 'test' });
    const q = calls.find((c) => c.sql.includes('l3:threat-risks'))!;
    expect(q.sql).toMatch(/threatens/);
    expect(q.sql).toMatch(/inverse_of/);
    expect(q.params[0]).toEqual([D1]);
    expect(q.params[1]).toEqual([A1]);
    expect(calls.some((c) => c.sql === DERIVED_RULES['mn.risk'].sql && c.params[0].includes('k-risk-1'))).toBe(true);
    expect(out.risks).toEqual(['k-risk-1']);
  });

  it('标记相关 scope dirty：边所在会议 + 节点所属会议 / scope', async () => {
    const { db, calls } = fakeDb({
      relations: [falsifyEdge],
      underpinned: { [A1]: [D1] },
      nodeMeetings: [{ mid: 'm-old', sid: S1 }, { mid: null, sid: null }],
      scopes: [S1, 's2'],
    });
    const out = await propagateRelationChange(db, { relationIds: ['r-f'], cause: 'stage2' });
    const mark = calls.find((c) => c.sql.includes('l3:mark-dirty'))!;
    expect(mark.sql).toMatch(/UPDATE mn_scopes/);
    expect(mark.sql).toMatch(/dirty_at = NOW\(\)/);
    expect(mark.sql).toMatch(/mn_scope_members/);
    expect(mark.params[0]).toEqual(expect.arrayContaining([M, 'm-old']));
    expect(mark.params[1]).toEqual([S1]);
    expect(mark.params[2]).toMatch(/relation\.changed/);
    expect(mark.params[2]).toMatch(/stage2/);
    expect(out.dirtyScopes).toEqual([S1, 's2']);
  });
});

describe('DERIVED_RULES · 边被驳回 / 撤回后回到基线', () => {
  it('非 staged 行：曾有相关边、现在都不 active 时也重算（状态回到未完成 / 当前有效 / 未验证 / 未解决）', () => {
    for (const t of ['mn.commitment', 'mn.decision', 'mn.assumption', 'mn.question']) {
      const sql = DERIVED_RULES[t].sql;
      expect(sql, t).toMatch(/status IN \('rejected','retracted'\)/);
      expect(sql, t).toMatch(/had_inactive/);
    }
    expect(DERIVED_RULES['mn.decision'].sql).toMatch(/d\.source = 'staged' OR tgt\.had_inactive/);
    expect(DERIVED_RULES['mn.question'].sql).toMatch(/q\.source = 'staged' OR tgt\.had_inactive/);
  });
});

describe('DERIVED_RULES · 风险热度受 needs_review / 证伪加权', () => {
  it('风险规则看 threatens / inverse_of 边，目标决策 needs_review 或假设被证伪时加权', () => {
    const r = DERIVED_RULES['mn.risk'];
    expect(r.rels).toEqual(expect.arrayContaining(['same_as', 'threatens', 'inverse_of']));
    expect(r.sql).toMatch(/needs_review/);
    expect(r.sql).toMatch(/falsified/);
    expect(r.sql).toMatch(/review_boost/);
  });
});

function makeBus() {
  const em = new EventEmitter();
  const published: Array<{ e: string; p: any }> = [];
  let pending: Promise<void>[] = [];
  return {
    published,
    flush: async () => { while (pending.length) { const p = pending; pending = []; await Promise.all(p); } },
    publish: vi.fn(async (e: string, p: any) => { published.push({ e, p }); em.emit(e, p); }),
    subscribe: vi.fn((e: string, h: (p: any) => Promise<void>) => { em.on(e, (p) => { pending.push(h(p).catch(() => {})); }); }),
    unsubscribe: vi.fn(),
  };
}

describe('事件接线', () => {
  it('registerRelationPropagation 每个 eventBus 只注册一次；收到事件后传播并发 mn.scope.dirty', async () => {
    const bus = makeBus();
    const { db, calls } = fakeDb({ relations: [falsifyEdge], scopes: [S1] });
    const deps = { db, eventBus: bus } as any;
    registerRelationPropagation(deps);
    registerRelationPropagation(deps);
    expect(bus.subscribe).toHaveBeenCalledTimes(1);
    expect(bus.subscribe.mock.calls[0][0]).toBe(RELATION_CHANGED_EVENT);
    await emitRelationChanged(deps, { workspaceId: WS, relationIds: ['r-f'], cause: 'test' });
    await bus.flush();
    expect(calls.filter((c) => c.sql.includes('l3:load-relations'))).toHaveLength(1);
    const dirty = bus.published.find((x) => x.e === SCOPE_DIRTY_EVENT)!;
    expect(dirty.p).toMatchObject({ scopeIds: [S1], cause: 'test' });
  });

  it('MN_L3_PROPAGATION=0 时收到事件不传播', async () => {
    process.env.MN_L3_PROPAGATION = '0';
    const bus = makeBus();
    const { db, calls } = fakeDb({ relations: [falsifyEdge] });
    registerRelationPropagation({ db, eventBus: bus } as any);
    await emitRelationChanged({ db, eventBus: bus } as any, { relationIds: ['r-f'], cause: 'test' });
    await bus.flush();
    expect(calls).toHaveLength(0);
  });

  it('emitRelationChanged 没有 eventBus / 空载荷时安全返回', async () => {
    await expect(emitRelationChanged({} as any, { relationIds: ['x'], cause: 't' })).resolves.toBeUndefined();
    const bus = makeBus();
    await emitRelationChanged({ eventBus: bus } as any, { relationIds: [], meetingIds: [], cause: 't' });
    expect(bus.publish).not.toHaveBeenCalled();
  });

  it('复核 confirm / reject 传入 eventBus 时发 relation.changed', async () => {
    const bus = makeBus();
    const query = vi.fn(async (sql: string) => {
      if (/SELECT id, workspace_id, status/.test(sql)) {
        return { rows: [{ id: 'r-1', workspace_id: WS, status: 'proposed', created_by: 'llm', rel: 'completes', attrs: {} }] };
      }
      return { rows: [{ id: 'r-1', status: 'active', created_by: 'human', rel: 'completes' }] };
    });
    await confirmRelation({ query } as any, 'r-1', { workspaceId: WS, eventBus: bus as any });
    await rejectRelation({ query } as any, 'r-1', { workspaceId: WS, eventBus: bus as any, reason: '不对' });
    const ev = bus.published.filter((x) => x.e === RELATION_CHANGED_EVENT);
    expect(ev).toHaveLength(2);
    expect(ev[0].p).toMatchObject({ workspaceId: WS, relationIds: ['r-1'], cause: 'review.confirm' });
    expect(ev[1].p).toMatchObject({ cause: 'review.reject' });
  });
});
