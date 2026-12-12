import Fastify from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MeetingNotesEngine } from '../../../src/modules/meeting-notes/MeetingNotesEngine.js';
import { createRouter } from '../../../src/modules/meeting-notes/router.js';

const workspace = '42cbfe52-e14c-4d90-b266-806a44ec4d0c';
vi.mock('../../../src/middleware/auth.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/middleware/auth.js')>(),
  authenticate: async (request: { auth?: object; headers: Record<string, string> }) => {
    request.auth = request.headers['x-api-key'] ? { via: 'api-key' } : request.headers['x-unassigned'] ? { via: 'session' } : { via: 'session', workspace: { id: workspace } };
  },
}));
const query = vi.fn();
const listAxisVersions = vi.fn();
const enqueueRun = vi.fn();
const diffVersions = vi.fn();
let app: ReturnType<typeof Fastify>;
beforeEach(async () => {
  vi.resetAllMocks();
  app = Fastify();
  await app.register(createRouter({ deps: { db: { query } }, enqueueRun, listAxisVersions, diffVersions } as unknown as MeetingNotesEngine));
});
afterEach(async () => { await app.close(); vi.unstubAllEnvs(); });

const v = '8797f31b-7779-4d3f-8732-f22a1a87df11';
const u = '5e7a629f-b888-4301-9972-1bbcecb08355';

it.each(['', 'invalid', v + '&meetingId=' + u])('复核参数 %s 无效时不得返回整个工作区', async id => {
  query.mockResolvedValue({ rows: [] });
  const response = await app.inject('/relations/review?meetingId=' + id);
  expect(response.statusCode).toBe(400);
  expect(query).not.toHaveBeenCalled();
});

it('列表和对比都传入会话工作区', async () => {
  listAxisVersions.mockResolvedValue([]);
  diffVersions.mockResolvedValue(null);
  expect((await app.inject('/versions/library/people')).statusCode).toBe(200);
  expect(listAxisVersions).toHaveBeenCalledWith(workspace, { kind: 'library', id: undefined }, 'people');
  expect((await app.inject('/versions/' + v + '/diff?vs=' + u)).statusCode).toBe(404);
  expect(diffVersions).toHaveBeenCalledWith(workspace, v, u);
});
it('未选工作区不展示跨会版本', async () => {
  const result = await app.inject({ url: '/versions/library/people', headers: { 'x-api-key': 'key' } });
  expect(result.statusCode).toBe(403);
  expect(listAxisVersions).not.toHaveBeenCalled();
});
it('快照及恢复预览在读原始数据前校验工作区，不可见时不写入', async () => {
  query.mockResolvedValue({ rows: [] });
  const snap = await app.inject({ url: '/versions', method: 'POST', payload: { scopeKind: 'meeting', scopeId: v, axis: 'people' } });
  expect(snap.statusCode).toBe(404);
  const restore = await app.inject({ url: '/versions/' + v + '/restore', method: 'POST', payload: { dryRun: true } });
  expect(restore.statusCode).toBe(404);
  expect(query).toHaveBeenCalledTimes(2);
  for (const [sql, args] of query.mock.calls) {
    expect(sql).toMatch(/workspace_id = \$\d/);
    expect(args).toContain(workspace);
  }
});

it('尚未加入工作区的用户不能读取版本', async () => {
  const result = await app.inject({ url: '/versions/library/people', headers: { 'x-unassigned': 'true' } });
  expect(result.statusCode).toBe(403);
  expect(listAxisVersions).not.toHaveBeenCalled();
});

function submit(scope: { kind: string; id?: string }, headers: Record<string, string> = {}) {
  vi.stubEnv('MN_MIN_TRANSCRIPT_CHARS', '2000');
  enqueueRun.mockResolvedValue({ ok: true, runId: 'run' });
  return app.inject({ method: 'POST', url: '/runs', headers, payload: { scope, axis: 'people', mode: 'multi-axis' } });
}

it.each([{ 'x-unassigned': 'true' }, { 'x-api-key': 'key' }])('全库重算必须有会话工作区 %o', async headers => {
  const result = await submit({ kind: 'library' }, headers);
  expect(result.statusCode).toBe(403);
  expect(query).not.toHaveBeenCalled();
  expect(enqueueRun).not.toHaveBeenCalled();
});

it('全库预检只对本工作区的会议统计字数，不能用其他工作区补足', async () => {
  query.mockResolvedValueOnce({ rows: [{ id: u }] }).mockResolvedValueOnce({ rows: [{ total: 19 }] });
  const result = await submit({ kind: 'library' });
  expect(result.json()).toMatchObject({ code: 'INSUFFICIENT_TRANSCRIPT', detail: { totalChars: 19, meetingCount: 1 } });
  expect(query.mock.calls[0]).toEqual([expect.stringMatching(/FROM assets WHERE workspace_id = \$1/), [workspace]]);
  expect(query.mock.calls[1]).toEqual([expect.stringMatching(/workspace_id = \$2/), [[u], workspace]]);
  expect(enqueueRun).not.toHaveBeenCalled();
});

it('仍然允许本工作区的空库清理任务', async () => {
  query.mockResolvedValue({ rows: [] });
  const result = await submit({ kind: 'library' });
  expect(result.statusCode).toBe(200);
  expect(query.mock.calls[0][1]).toEqual([workspace]);
  expect(enqueueRun).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: workspace, scope: { kind: 'library' } }));
});

it.each(['project', 'topic', 'client', 'meeting'])('空范围或当前工作区不可见的 %s 不入队', async kind => {
  query.mockResolvedValue({ rows: [] });
  const result = await submit(kind === 'library' ? { kind } : { kind, id: v });
  expect(result.json().code).toBe('EMPTY_SCOPE');
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0][1]).toContain(workspace);
  expect(enqueueRun).not.toHaveBeenCalled();
});

it.each(['project', 'topic', 'client'])('预检和入队使用相同工作区、分组和类别 %s', async kind => {
  query.mockResolvedValueOnce({ rows: [{ id: u }] }).mockResolvedValueOnce({ rows: [{ total: 6000 }] });
  const result = await submit({ kind, id: v });
  expect(result.statusCode).toBe(200);
  expect(query.mock.calls[0]).toEqual([expect.stringMatching(/m.workspace_id = \$2 AND s.kind = \$3/), [v, workspace, kind]]);
  expect(query.mock.calls[1][1]).toEqual([[u], workspace]);
  expect(enqueueRun).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: workspace, scope: { kind, id: v } }));
});

it.each(['scope', 'client'])('在工作区内解析旧式 %s 分组别名再用实际类别入队', async kind => {
  query.mockResolvedValueOnce({ rows: [{ id: v, kind: 'client' }] })
    .mockResolvedValueOnce({ rows: [{ id: u }] }).mockResolvedValueOnce({ rows: [{ total: 3200 }] });
  const result = await submit({ kind, id: 'team' });
  expect(result.statusCode).toBe(200);
  expect(query.mock.calls[0]).toEqual([expect.stringMatching(/workspace_id = \$1/), [workspace, 'team', kind === 'scope' ? null : kind]]);
  expect(query.mock.calls[1][1]).toEqual([v, workspace, 'client']);
  expect(enqueueRun).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: workspace, scope: { kind: 'client', id: v } }));
});

it('旧式 scope 别名有歧义时拒绝，不选取第一条重算', async () => {
  query.mockResolvedValueOnce({ rows: [{ id: v, kind: 'project' }, { id: u, kind: 'topic' }] });
  const result = await submit({ kind: 'scope', id: 'team' });
  expect(result.statusCode).toBe(400);
  expect(query).toHaveBeenCalledTimes(1);
  expect(enqueueRun).not.toHaveBeenCalled();
});
