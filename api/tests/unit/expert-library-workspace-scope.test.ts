/**
 * 专家列表 / 详情按工作区隔离
 * - 登录 session：只看当前工作区 + 共享工作区的专家；别的 workspace 的专家详情与子资源 404
 * - API Key：保持全量（内部脚本兼容）
 * - session 未选工作区：什么都看不到
 * - 新建专家落到当前 session 的工作区
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { ExpertProfile } from '../../src/modules/expert-library/types.js';

const WS_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WS_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const WS_SHARED = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

let credential: 'session' | 'api-key' = 'session';
let selected: string | null = WS_A;

vi.mock('../../src/middleware/auth.js', async (original) => ({
  ...(await original<object>()),
  authenticate: async (req: any) => {
    req.auth = { via: credential, workspace: selected ? { id: selected } : null };
  },
}));

const rows = [
  { expert_id: 'A-1', name: '甲', workspace_id: WS_A, is_active: true },
  { expert_id: 'A-2', name: '停用甲', workspace_id: WS_A, is_active: false },
  { expert_id: 'B-1', name: '乙', workspace_id: WS_B, is_active: true },
  { expert_id: 'S-1', name: '共享', workspace_id: WS_SHARED, is_active: true },
];
const queries: { sql: string; params: any[] }[] = [];

const db = {
  query: async (sql: string, params: any[] = []) => {
    queries.push({ sql, params });
    // PUT 的"已存在且可见"检查
    if (sql.includes('AS visible')) {
      const [id, ws] = params;
      const r = rows.find((x) => x.expert_id === id);
      return { rows: r ? [{ visible: r.workspace_id === ws || r.workspace_id === WS_SHARED }] : [] };
    }
    // 可见专家 id
    if (sql.includes('_shared_workspace_ids')) {
      const [ws] = params;
      return {
        rows: rows
          .filter((r) => r.is_active && (r.workspace_id === ws || r.workspace_id === WS_SHARED))
          .map((r) => ({ expert_id: r.expert_id })),
      };
    }
    // /experts/full：按 id 过滤（session）或全量（API Key）
    if (sql.includes('FROM expert_profiles WHERE is_active = true')) {
      const ids: string[] | undefined = sql.includes('expert_id = ANY') ? params[0] : undefined;
      return {
        rows: rows
          .filter((r) => r.is_active && (!ids || ids.includes(r.expert_id)))
          .map((r) => ({ ...r, domain: ['E07'], display_metadata: {}, persona: {}, method: {}, emm: null, signature_phrases: [] })),
      };
    }
    return { rows: [] };
  },
};

vi.mock('../../src/kernel/workspace/index.js', async (original) => ({
  ...(await original<object>()),
  withWorkspaceTx: async (_ws: string, fn: (client: unknown) => unknown) => fn(db),
}));

function profile(expert_id: string, name: string): ExpertProfile {
  return {
    expert_id,
    name,
    domain: ['E07'],
    persona: { style: 's', tone: 't', bias: [] },
    method: { frameworks: [], reasoning: 'r', analysis_steps: [] },
    constraints: { must_conclude: true },
    output_schema: { format: 'markdown', sections: [] },
    anti_patterns: [],
    signature_phrases: [],
  } as unknown as ExpertProfile;
}

async function buildApp() {
  const { ExpertEngine } = await import('../../src/modules/expert-library/ExpertEngine.js');
  const { createRouter } = await import('../../src/modules/expert-library/router.js');
  const engine = new ExpertEngine({ db, llm: {} as any });
  // 引擎的列表 / 详情走内存缓存（fake db 对这些查询返回空）
  for (const r of rows.filter((x) => x.is_active)) engine.registerExpert(profile(r.expert_id, r.name));
  const app = Fastify();
  await app.register(createRouter(engine));
  return app;
}

const ids = (res: any): string[] => res.json().experts.map((e: any) => e.expert_id ?? e.id).sort();

describe('专家库按工作区隔离', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeEach(async () => {
    credential = 'session';
    selected = WS_A;
    queries.length = 0;
    app = await buildApp();
  });

  it('session 只看到本工作区 + 共享工作区的专家', async () => {
    expect(ids(await app.inject('/experts'))).toEqual(['A-1', 'S-1']);
    expect(ids(await app.inject('/experts/full'))).toEqual(['A-1', 'S-1']);
  });

  it('别的 workspace 的专家：详情与子资源 404，且不触发后续查询', async () => {
    for (const url of [
      '/experts/B-1',
      '/experts/B-1/knowledge',
      '/experts/B-1/performance',
      '/experts/B-1/invocations',
      '/experts/B-1/feedback-history',
    ]) {
      const res = await app.inject(url);
      expect(res.statusCode, url).toBe(404);
    }
    const put = await app.inject({ method: 'PUT', url: '/experts/B-1', payload: { name: '改' } });
    expect(put.statusCode).toBe(404);
    const del = await app.inject({ method: 'DELETE', url: '/experts/B-1' });
    expect(del.statusCode).toBe(404);
    const addKnowledge = await app.inject({ method: 'POST', url: '/experts/B-1/knowledge', payload: { title: 'x' } });
    expect(addKnowledge.statusCode).toBe(404);
    // 只有可见性查询，没有对 B-1 的读取 / 写入
    expect(queries.every((q) => !q.params.includes('B-1') || q.sql.includes('_shared_workspace_ids'))).toBe(true);
  });

  it('本工作区的专家详情与子资源正常', async () => {
    expect((await app.inject('/experts/A-1')).statusCode).toBe(200);
    expect((await app.inject('/experts/A-1/knowledge')).statusCode).toBe(200);
    expect((await app.inject('/experts/S-1')).statusCode).toBe(200);
  });

  it('切换工作区后看到的是另一个工作区的专家', async () => {
    selected = WS_B;
    expect(ids(await app.inject('/experts'))).toEqual(['B-1', 'S-1']);
    expect((await app.inject('/experts/A-1')).statusCode).toBe(404);
    expect((await app.inject('/experts/B-1')).statusCode).toBe(200);
  });

  it('session 未选工作区：列表为空、详情 404', async () => {
    selected = null;
    expect(ids(await app.inject('/experts'))).toEqual([]);
    expect(ids(await app.inject('/experts/full'))).toEqual([]);
    expect((await app.inject('/experts/A-1')).statusCode).toBe(404);
    expect(queries.some((q) => q.sql.includes('_shared_workspace_ids'))).toBe(false);
  });

  it('API Key 保持全量，且不做工作区过滤', async () => {
    credential = 'api-key';
    expect(ids(await app.inject('/experts'))).toEqual(['A-1', 'B-1', 'S-1']);
    expect(ids(await app.inject('/experts/full'))).toEqual(['A-1', 'B-1', 'S-1']);
    expect((await app.inject('/experts/B-1')).statusCode).toBe(200);
    expect(queries.some((q) => q.sql.includes('_shared_workspace_ids'))).toBe(false);
  });

  it('新建专家落到当前 session 的工作区', async () => {
    const res = await app.inject({ method: 'POST', url: '/experts', payload: { expert_id: 'N-1', name: '新' } });
    expect(res.statusCode).toBe(201);
    const assign = queries.find((q) => q.sql.includes('workspace_id IS NULL'));
    expect(assign?.params).toEqual([WS_A, 'N-1']);

    queries.length = 0;
    const put = await app.inject({ method: 'PUT', url: '/experts/N-2', payload: { name: '新2' } });
    expect(put.statusCode).toBe(200);
    expect(queries.find((q) => q.sql.includes('workspace_id IS NULL'))?.params).toEqual([WS_A, 'N-2']);
  });

  it('API Key 新建专家不指定工作区（与原来一致）', async () => {
    credential = 'api-key';
    const res = await app.inject({ method: 'POST', url: '/experts', payload: { expert_id: 'N-3', name: '新3' } });
    expect(res.statusCode).toBe(201);
    expect(queries.some((q) => q.sql.includes('workspace_id IS NULL'))).toBe(false);
  });
});
