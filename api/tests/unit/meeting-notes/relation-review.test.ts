/**
 * ADR-005 G2.4 · 待确认关系（proposed）复核接口
 *
 * - listRelationsForReview：默认列 proposed；可按 workspace / rel / meeting 过滤；附带两端节点文本
 *   （按节点类型批量取：mn.* 节点表、mn.meeting → assets 标题、content.entity → 主体名）和会议标题
 * - confirmRelation：proposed / active → active，created_by='human'（此后重跑不会覆盖）
 * - rejectRelation：proposed / active → rejected，created_by='human'（阻止 LLM 再次生成）
 * - 跨 workspace → WS_MISMATCH；不存在 → NOT_FOUND；已 rejected / retracted → NOT_PENDING
 * - 路由：GET /relations/review、POST /relations/:id/confirm、POST /relations/:id/reject
 */
import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import {
  listRelationsForReview,
  confirmRelation,
  rejectRelation,
} from '../../../src/modules/meeting-notes/review/relationReviewService.js';
import { createRouter } from '../../../src/modules/meeting-notes/router.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const R1 = 'r1111111-1111-1111-1111-111111111111'.replace('r', '0');
const M = '11111111-1111-1111-1111-111111111111';

function relRow(over: Record<string, unknown> = {}) {
  return {
    id: R1, workspace_id: WS, src_type: 'mn.meeting', src_id: M, dst_type: 'mn.commitment', dst_id: 'c-old',
    rel: 'completes', layer: 'L2', meeting_id: M, meeting_date: '2026-05-01T00:00:00Z',
    evidence: [{ turn: 3, quote: '签完了' }], attrs: {}, confidence: '0.70', created_by: 'llm', status: 'proposed',
    prompt_version: 'stage2@v1', created_at: '2026-05-02T00:00:00Z', meeting_title: '渠道周会',
    ...over,
  };
}

function listDb(rows: any[]) {
  const calls: Array<{ sql: string; params: any[] }> = [];
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    if (/FROM mn_relations/.test(sql)) return { rows };
    if (/FROM mn_commitments/.test(sql)) return { rows: [{ id: 'c-old', text: '老周签合同', meeting_id: 'm-old' }] };
    if (/FROM mn_decisions/.test(sql)) return { rows: [{ id: 'd-new', text: '返点 3%', meeting_id: M }] };
    if (/FROM assets/.test(sql)) return { rows: [{ id: M, text: '渠道周会', meeting_id: M }] };
    if (/FROM content_entities/.test(sql)) return { rows: [{ id: 'e1', text: '星河项目', meeting_id: null }] };
    return { rows: [] };
  });
  return { db: { query } as any, calls };
}

describe('listRelationsForReview', () => {
  it('默认 proposed，按 workspace 过滤，附两端节点文本与会议标题', async () => {
    const { db, calls } = listDb([
      relRow(),
      relRow({ id: 'x2', src_type: 'mn.decision', src_id: 'd-new', dst_type: 'content.entity', dst_id: 'e1', rel: 'about', layer: 'L1' }),
    ]);
    const items = await listRelationsForReview(db, { workspaceId: WS });
    const rq = calls.find((c) => /FROM mn_relations/.test(c.sql))!;
    expect(rq.sql).toMatch(/status = ANY\(\$1::text\[\]\)/);
    expect(rq.params[0]).toEqual(['proposed']);
    expect(rq.params).toContain(WS);
    expect(items[0]).toMatchObject({
      id: R1, rel: 'completes', layer: 'L2', status: 'proposed', confidence: 0.7, createdBy: 'llm',
      meetingId: M, meetingTitle: '渠道周会',
      src: { type: 'mn.meeting', id: M, text: '渠道周会' },
      dst: { type: 'mn.commitment', id: 'c-old', text: '老周签合同', meetingId: 'm-old' },
      evidence: [{ turn: 3, quote: '签完了' }],
    });
    expect(items[1].src.text).toBe('返点 3%');
    expect(items[1].dst.text).toBe('星河项目');
    // 节点文本按类型批量取，每类一条查询
    expect(calls.filter((c) => /FROM mn_commitments/.test(c.sql))).toHaveLength(1);
  });

  it('rel / meetingId / status / limit 过滤；未知 status 回退 proposed；limit 夹到 1–500', async () => {
    const { db, calls } = listDb([]);
    await listRelationsForReview(db, { workspaceId: null, status: 'all', rel: 'completes', meetingId: M, limit: 9999 });
    const rq = calls[0];
    expect(rq.params[0]).toEqual(['proposed', 'active', 'rejected']);
    expect(rq.params).toContain('completes');
    expect(rq.params).toContain(M);
    expect(rq.params).toContain(500);
    expect(rq.params).not.toContain(WS);
    await listRelationsForReview(db, { status: 'weird' });
    expect(calls.at(-1)!.params[0]).toEqual(['proposed']);
  });
});

function actionDb(current: Record<string, unknown> | null) {
  const calls: Array<{ sql: string; params: any[] }> = [];
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    if (/^\s*SELECT/i.test(sql)) return { rows: current ? [current] : [] };
    if (/UPDATE mn_relations/.test(sql)) return { rows: [{ ...current, status: params[1], created_by: 'human' }], rowCount: 1 };
    return { rows: [] };
  });
  return { db: { query } as any, calls };
}

describe('confirmRelation / rejectRelation', () => {
  it('确认：→ active + created_by=human，attrs 记录复核信息', async () => {
    const { db, calls } = actionDb(relRow());
    const r = await confirmRelation(db, R1, { workspaceId: WS, userId: 'u1' });
    expect(r).toMatchObject({ id: R1, status: 'active', createdBy: 'human' });
    const upd = calls.find((c) => /UPDATE mn_relations/.test(c.sql))!;
    expect(upd.sql).toMatch(/created_by = 'human'/);
    expect(upd.params[1]).toBe('active');
    const attrs = JSON.parse(upd.params[2]);
    expect(attrs.review).toMatchObject({ action: 'confirm', by: 'u1', previousStatus: 'proposed', previousCreatedBy: 'llm' });
  });

  it('驳回：→ rejected + created_by=human，记录原因', async () => {
    const { db, calls } = actionDb(relRow({ status: 'active' }));
    const r = await rejectRelation(db, R1, { workspaceId: WS, reason: '不是同一份合同' });
    expect(r.status).toBe('rejected');
    const upd = calls.find((c) => /UPDATE mn_relations/.test(c.sql))!;
    expect(upd.params[1]).toBe('rejected');
    expect(JSON.parse(upd.params[2]).review).toMatchObject({ action: 'reject', reason: '不是同一份合同' });
  });

  it('错误：不存在 / 跨 workspace / 已驳回或已撤回', async () => {
    await expect(confirmRelation(actionDb(null).db, R1, { workspaceId: WS })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(confirmRelation(actionDb(relRow({ workspace_id: 'other' })).db, R1, { workspaceId: WS })).rejects.toMatchObject({ code: 'WS_MISMATCH' });
    await expect(rejectRelation(actionDb(relRow({ status: 'rejected' })).db, R1, {})).rejects.toMatchObject({ code: 'NOT_PENDING' });
    await expect(confirmRelation(actionDb(relRow({ status: 'retracted' })).db, R1, {})).rejects.toMatchObject({ code: 'NOT_PENDING' });
    // workspaceId 为 null（api-key 管理员视图）不校验 workspace
    await expect(confirmRelation(actionDb(relRow({ workspace_id: 'other' })).db, R1, { workspaceId: null })).resolves.toMatchObject({ status: 'active' });
  });
});

describe('路由', () => {
  async function app(db: any) {
    const f = Fastify({ logger: false });
    await f.register(createRouter({ deps: { db } } as any), { prefix: '/mn' });
    await f.ready();
    return f;
  }
  const headers = { 'x-api-key': 'dev-api-key-change-in-production' };

  it('GET /relations/review 返回 { items }', async () => {
    const { db } = listDb([relRow()]);
    const f = await app(db);
    const res = await f.inject({ method: 'GET', url: '/mn/relations/review?rel=completes', headers });
    expect(res.statusCode).toBe(200);
    expect(res.json().items[0]).toMatchObject({ id: R1, rel: 'completes' });
    await f.close();
  });

  it('POST /relations/:id/confirm、/reject；非法 id → 400；不存在 → 404', async () => {
    const f = await app(actionDb(relRow()).db);
    const ok = await f.inject({ method: 'POST', url: `/mn/relations/${R1}/confirm`, headers, payload: {} });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ ok: true, relation: { status: 'active' } });
    const rej = await f.inject({ method: 'POST', url: `/mn/relations/${R1}/reject`, headers, payload: { reason: 'x' } });
    expect(rej.json()).toMatchObject({ ok: true, relation: { status: 'rejected' } });
    const bad = await f.inject({ method: 'POST', url: '/mn/relations/not-a-uuid/confirm', headers, payload: {} });
    expect(bad.statusCode).toBe(400);
    await f.close();
    const f2 = await app(actionDb(null).db);
    const nf = await f2.inject({ method: 'POST', url: `/mn/relations/${R1}/reject`, headers, payload: {} });
    expect(nf.statusCode).toBe(404);
    await f2.close();
  });
});
