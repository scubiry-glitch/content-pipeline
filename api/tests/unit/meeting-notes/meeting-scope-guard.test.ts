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
const diffVersions = vi.fn();
let app: ReturnType<typeof Fastify>;
beforeEach(async () => {
  vi.resetAllMocks();
  app = Fastify();
  await app.register(createRouter({ deps: { db: { query } }, listAxisVersions, diffVersions } as unknown as MeetingNotesEngine));
});
afterEach(async () => { await app.close(); });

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
