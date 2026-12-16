// import-as-expert 的工作区归属：在哪个工作区发起，专家就存到哪个工作区。
// 全部在进程内跑（mock authenticate + db.query），不连数据库。
import Fastify from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MeetingNotesEngine } from '../../../src/modules/meeting-notes/MeetingNotesEngine.js';
import { createRouter } from '../../../src/modules/meeting-notes/router.js';

const WS_99WIKI = '35c6d155-da46-4630-a813-2b2f04f4f8a6';
const WS_DEFAULT = '61307c1b-f493-45d2-803d-1250ad26c14c';
const PERSON = '11111111-2222-4333-8444-555555555555';

vi.mock('../../../src/middleware/auth.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/middleware/auth.js')>(),
  authenticate: async (request: { auth?: object; headers: Record<string, string> }) => {
    request.auth = request.headers['x-api-key'] ? { via: 'api-key' }
      : request.headers['x-unassigned'] ? { via: 'session' }
      : { via: 'session', workspace: { id: WS_99WIKI } };
  },
}));

type ExistingRow = {
  expert_id: string; name: string; domain: string[]; display_metadata: object;
  updated_at: string; workspace_id: string; workspace_name: string;
};

// router 的 Workspace 守卫（/people/:id → mn_people）走 db/connection 的 query，不走 engine.deps.db
const guardQuery = vi.fn();
vi.mock('../../../src/db/connection.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/db/connection.js')>(),
  query: (...args: unknown[]) => guardQuery(...args),
}));

const query = vi.fn();
let app: ReturnType<typeof Fastify>;
let existing: ExistingRow | null;

beforeEach(async () => {
  vi.resetAllMocks();
  existing = null;
  guardQuery.mockResolvedValue({ rows: [{ ok: 1 }] }); // 默认：人物属于当前工作区
  query.mockImplementation(async (sql: string) => {
    if (/FROM mn_people WHERE id/.test(sql)) {
      return { rows: [{ canonical_name: '张三', profile: { content: '```json\n{"name":"张三","expert_id":"S-zhangsan"}\n```' } }] };
    }
    if (/FROM expert_profiles e/.test(sql)) return { rows: existing ? [existing] : [] };
    if (/SELECT name FROM workspaces/.test(sql)) return { rows: [{ name: '99wiki' }] };
    return { rows: [] };
  });
  app = Fastify();
  await app.register(createRouter({ deps: { db: { query } } } as unknown as MeetingNotesEngine));
});
afterEach(async () => { await app.close(); });

function post(body: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return app.inject({
    method: 'POST',
    url: `/people/${PERSON}/import-as-expert`,
    headers,
    payload: { domainCode: 'S', level: 'senior', ...body },
  });
}
const insertCall = () => query.mock.calls.find(([sql]) => /INSERT INTO expert_profiles/.test(sql));
const rowIn = (workspaceId: string, workspaceName: string): ExistingRow => ({
  expert_id: 'S-zhangsan', name: '张三', domain: ['特级专家'], display_metadata: {},
  updated_at: '2026-12-01T00:00:00Z', workspace_id: workspaceId, workspace_name: workspaceName,
});

it('新建：专家存到发起请求的工作区', async () => {
  const res = await post();
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({
    ok: true, dryRun: false, wasOverwrite: false, crossWorkspace: false,
    workspaceId: WS_99WIKI, workspaceName: '99wiki', expert_id: 'S-zhangsan',
  });
  const [sql, args] = insertCall()!;
  expect(sql).toMatch(/is_active, workspace_id\)/);
  expect(args.at(-1)).toBe(WS_99WIKI);
});

it('dry-run 只预览，不写库', async () => {
  const res = await post({ dryRun: true });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({
    dryRun: true, willOverwrite: false, crossWorkspace: false,
    workspaceId: WS_99WIKI, workspaceName: '99wiki', existing: null,
  });
  expect(insertCall()).toBeUndefined();
  expect(query.mock.calls.some(([sql]) => /UPDATE mn_people/.test(sql))).toBe(false);
});

it('更新：同工作区已存在 → 覆盖，留在原工作区', async () => {
  existing = rowIn(WS_99WIKI, '99wiki');
  const res = await post({ expertIdSlug: 'zhangsan' });
  expect(res.json()).toMatchObject({
    wasOverwrite: true, crossWorkspace: false, workspaceId: WS_99WIKI, workspaceName: '99wiki', expert_id: 'S-zhangsan',
  });
  const [sql] = insertCall()!;
  expect(sql).not.toMatch(/workspace_id = EXCLUDED/);
});

it('跨工作区：只提示，原地覆盖，不搬家', async () => {
  existing = rowIn(WS_DEFAULT, 'Default');
  const dry = await post({ dryRun: true });
  expect(dry.json()).toMatchObject({
    willOverwrite: true, crossWorkspace: true, workspaceId: WS_DEFAULT, workspaceName: 'Default',
  });
  expect(dry.json().existing).toMatchObject({ workspace_id: WS_DEFAULT, workspace_name: 'Default' });

  const res = await post();
  expect(res.json()).toMatchObject({
    wasOverwrite: true, crossWorkspace: true, workspaceId: WS_DEFAULT, workspaceName: 'Default',
  });
  const [sql, args] = insertCall()!;
  expect(sql).not.toMatch(/workspace_id = EXCLUDED/);
  expect(args.at(-1)).toBe(WS_99WIKI); // 传入当前工作区，但 ON CONFLICT 不改写
});

it('未加入工作区的账号不能导入', async () => {
  const res = await post({}, { 'x-unassigned': 'true' });
  expect(res.statusCode).toBe(403);
  expect(res.json()).toMatchObject({ code: 'NO_WORKSPACE' });
  expect(query).not.toHaveBeenCalled();
});

it('人物不属于当前工作区 → 守卫先拦（404），不读不写', async () => {
  guardQuery.mockResolvedValue({ rows: [] });
  const res = await post();
  expect(res.statusCode).toBe(404);
  // 守卫按写模式严格比对当前工作区（POST 不享受 is_shared）
  const [sql, args] = guardQuery.mock.calls[0];
  expect(sql).toMatch(/FROM "mn_people" WHERE "id" = \$1 AND workspace_id = \$2/);
  expect(args).toEqual([PERSON, WS_99WIKI]);
  expect(query).not.toHaveBeenCalled();
});

it('api-key 没有工作区概念：沿用表默认值', async () => {
  const res = await post({}, { 'x-api-key': 'key' });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({ wasOverwrite: false, workspaceId: null, workspaceName: null });
  const [sql, args] = insertCall()!;
  expect(sql).not.toMatch(/workspace_id\)/);
  expect(args).toHaveLength(11);
});

it('截断未闭合的 ```json 区块自动 salvage 修复并完成预览导入', async () => {
  const truncatedContent = [
    '# 刘静',
    '## 7. 专家库档案',
    '```json',
    '{',
    '  "expert_id": "liu-jing",',
    '  "name": "刘静",',
    '  "domain": ["个贷转型", "差异化竞争"],',
    '  "signature_phrases": ["先嫁接外部平台"],',
    '  "anti_patterns": ["不会盲目内卷',
  ].join('\n');
  query.mockImplementation(async (sql: string) => {
    if (/FROM mn_people WHERE id/.test(sql)) {
      return { rows: [{ canonical_name: '刘静', profile: { content: truncatedContent } }] };
    }
    if (/FROM expert_profiles e/.test(sql)) return { rows: [] };
    if (/SELECT name FROM workspaces/.test(sql)) return { rows: [{ name: '99wiki' }] };
    return { rows: [] };
  });

  const res = await post({ dryRun: true });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({
    ok: true,
    dryRun: true,
    preview: {
      expert_id: 'S-liu-jing',
      name: '刘静',
      signature_phrases: ['先嫁接外部平台'],
    },
  });
});
