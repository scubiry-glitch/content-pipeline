import Fastify from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MeetingNotesEngine } from '../../../src/modules/meeting-notes/MeetingNotesEngine.js';
import { createRouter } from '../../../src/modules/meeting-notes/router.js';

const workspace = '42cbfe52-e14c-4d90-b266-806a44ec4d0c';
vi.mock('../../../src/middleware/auth.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/middleware/auth.js')>(),
  authenticate: async (request: { auth?: object; headers: Record<string, string> }) => {
    request.auth = request.headers['x-api-key'] ? { via: 'api-key' } : { via: 'session', workspace: { id: workspace } };
  },
}));
const query = vi.fn();
const listRuns = vi.fn();
let app: ReturnType<typeof Fastify>;
beforeEach(async () => {
  vi.resetAllMocks();
  app = Fastify();
  await app.register(createRouter({ deps: { db: { query } }, listRuns } as unknown as MeetingNotesEngine));
});
afterEach(async () => { await app.close(); });

it('工作区内统计有效节点。本周从今天起至下周一，不含已逾期，详情可回到本场', async () => {
  const preview = { id: 'c1', text: '整理清单', meetingId: 'm1', owner: '小林' };
  query.mockResolvedValue({ rows: [
    { bucket: 'due', total: '2', items: [preview] },
    { bucket: 'overdue', total: '3', items: [] },
    { bucket: 'otherCommitments', total: '6', items: [] },
    { bucket: 'unresolved', total: '2', items: [] },
    { bucket: 'otherQuestions', total: '1', items: [] },
    { bucket: 'judgments', total: '4', items: [] },
  ] });
  const result = await app.inject('/today/stats?timeZone=Australia%2FSydney');
  expect(result.statusCode).toBe(200);
  expect(result.json()).toMatchObject({
    commitments: { total: 11, dueThisWeek: 2, overdue: 3 },
    openQuestions: { total: 3, longUnresolved: 2 },
    newJudgments: { total: 4 }, previews: { due: [preview] }, meta: { display_state: 'ok' },
  });
  const [sql, params] = query.mock.calls[0];
  expect(params).toEqual([workspace, 'Australia/Sydney']);
  expect(sql.match(/workspace_id = \$1/g)).toHaveLength(3);
  expect(sql.match(/node_status = 'active'/g)).toHaveLength(3);
  expect(sql).toContain("date_trunc('week'");
  expect(sql).toContain("interval '1 week'");
  expect(sql).toContain('due_at < today');
  expect(sql).toContain('due_at < next_monday');
});

it('仅有工作区的会话可读取明细，非法时区被拒绝', async () => {
  expect((await app.inject({ url: '/today/stats?timeZone=UTC', headers: { 'x-api-key': 'key' } })).statusCode).toBe(403);
  expect((await app.inject('/today/stats?timeZone=Wrong')).statusCode).toBe(400);
  expect(query).not.toHaveBeenCalled();
});

it('数据为空和数据库不可用有不同指示，降级时不会提供误导性的计数', async () => {
  query.mockResolvedValueOnce({ rows: [] }).mockRejectedValue(Object.assign(new Error('offline'), { code: '08006' }));
  const empty = (await app.inject('/today/stats')).json();
  expect(empty).toMatchObject({ commitments: { total: 0 }, meta: { display_state: 'empty' } });
  const unavailable = (await app.inject('/today/stats')).json();
  expect(unavailable.meta.display_state).toBe('degraded');
  expect(unavailable.commitments?.total).toBeUndefined();
});

it('解析记录查询保留现有返回结构，查询失败带降级标记', async () => {
  listRuns.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([]);
  const url = '/runs?scopeKind=meeting&state=succeeded&module=mn';
  expect((await app.inject(url)).json()).toMatchObject({ items: [], meta: { display_state: 'degraded' } });
  expect((await app.inject(url)).json()).toMatchObject({ items: [], meta: { display_state: 'empty' } });
  expect(listRuns).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: workspace, scopeKind: 'meeting', state: 'succeeded' }));
});

it('会议库首页保留列表兼容形状，断连带降级标记，正常空库不降级', async () => {
  query.mockRejectedValueOnce(Object.assign(new Error('offline'), { code: '08006' }))
    .mockResolvedValue({ rows: [] });
  const failed = await app.inject('/meetings?status=archived');
  expect(failed.statusCode).toBe(200);
  expect(failed.json()).toMatchObject({
    items: [], libraryRuns: [], nextCursor: null, meta: { display_state: 'degraded' },
  });
  const empty = (await app.inject('/meetings')).json();
  expect(empty).toMatchObject({ items: [], libraryRuns: [], nextCursor: null });
  expect(empty.meta?.display_state).not.toBe('degraded');
});

it('最近会议在工作区内按最后成功时间去重，单次查询只返回五场所需的字段', async () => {
  const finishedAt = '2026-12-12T23:00:00.000Z';
  query.mockResolvedValue({ rows: [
    { id: 'm1', title: '例会', finished_at: new Date(finishedAt), metadata: { private: true } },
    { id: 'm2', title: null, finished_at: '2026-12-12T21:00:00Z' },
  ] });
  const res = await app.inject('/today/recent?workspaceId=other&limit=99');
  expect(res.statusCode).toBe(200);
  expect(res.headers['cache-control']).toBe('no-store');
  expect(res.json().items).toEqual([
    { id: 'm1', title: '例会', finishedAt }, { id: 'm2', title: null, finishedAt: '2026-12-12T21:00:00Z' },
  ]);
  expect(res.json().meta).toMatchObject({ freshness: finishedAt, display_state: 'ok' });
  expect(query).toHaveBeenCalledOnce();
  const [sql, params] = query.mock.calls[0];
  expect(params).toEqual([workspace]);
  expect(sql).toContain('r.workspace_id = $1');
  expect(sql).toContain('a.workspace_id = $1');
  expect(sql).not.toMatch(/\.content\b/);
});

it('最近会议要求会话工作区，空数据和数据库断连分别处理', async () => {
  expect((await app.inject({ url: '/today/recent', headers: { 'x-api-key': 'key' } })).statusCode).toBe(403);
  expect(query).not.toHaveBeenCalled();
  query.mockResolvedValueOnce({ rows: [] }).mockRejectedValueOnce(Object.assign(new Error('offline'), { code: '08006' }));
  expect((await app.inject('/today/recent')).json()).toMatchObject({ items: [], meta: { display_state: 'empty' } });
  expect((await app.inject('/today/recent')).json()).toMatchObject({ items: [], meta: { display_state: 'degraded' } });
});

it.each(['overdue', 'due', 'unresolved', 'judgments'])('跟进明细 %s 只读当前工作区，先筛选再按预览顺序分页', async bucket => {
  const item = { id: 'a', text: '跟进事项', meetingId: 'm', owner: '小林', date: '2026-11-04T00:00:00Z' };
  query.mockResolvedValue({ rows: [{ bucket, items: [item], total: 31, updated_at: '2026-12-01T08:30:00Z' }] });
  const result = await app.inject('/today/follow-ups?bucket=' + bucket + '&timeZone=Australia%2FSydney&offset=30&limit=5');
  expect(result.statusCode).toBe(200);
  expect(result.headers['cache-control']).toBe('no-store');
  expect(result.json()).toMatchObject({
    items: [item], total: 31, meta: { display_state: 'ok', freshness: '2026-12-01T08:30:00.000Z' },
  });
  expect(query).toHaveBeenCalledOnce();
  const [sql, params] = query.mock.calls[0];
  expect(params).toEqual([workspace, 'Australia/Sydney', bucket, 30, 5]);
  expect(sql.match(/workspace_id = \$1/g)).toHaveLength(3);
  expect(sql.match(/node_status = 'active'/g)).toHaveLength(3);
  expect(sql).toContain('WHERE bucket = $3');
  expect(sql).toContain('ORDER BY row_number_in_bucket');
});

it('跟进明细限制分类和分页输入，拒绝缺少会话工作区的访问', async () => {
  const path = '/today/follow-ups?bucket=due';
  expect((await app.inject({ url: path, headers: { 'x-api-key': 'key' } })).statusCode).toBe(403);
  for (const url of ['/today/follow-ups', '/today/follow-ups?bucket=otherCommitments',
    ...['timeZone=Wrong', 'limit=0', 'offset=-1', 'limit=3.5', 'offset=1e2', 'limit=101', 'offset=',
      'offset=999999999999999999999', 'bucket=overdue', 'workspaceId=other'].map(q => path + '&' + q)]) {
    expect((await app.inject(url)).statusCode, url).toBe(400);
  }
  expect(query).not.toHaveBeenCalled();
});

it('默认读前三十项，翻到末页保留总数，区分空数据与降级', async () => {
  const url = '/today/follow-ups?bucket=judgments&timeZone=UTC';
  query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ total: 4, items: null }] })
    .mockRejectedValueOnce(Object.assign(new Error('offline'), { code: '08006' }));
  expect((await app.inject(url)).json()).toMatchObject({ items: [], total: 0, meta: { display_state: 'empty' } });
  expect(query.mock.calls[0][1]).toEqual([workspace, 'UTC', 'judgments', 0, 30]);
  expect((await app.inject(url + '&offset=30')).json()).toMatchObject({ items: [], total: 4 });
  expect((await app.inject(url)).json()).toMatchObject({ items: [], meta: { display_state: 'degraded' } });
});
