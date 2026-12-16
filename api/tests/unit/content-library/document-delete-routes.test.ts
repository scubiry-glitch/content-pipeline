/** 文档节点软删除：DELETE /documents/:id 按会话工作区打 is_deleted 标记，不动派生数据。 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../../../src/kernel/workspace/index.js', () => ({
  withWorkspaceTx: (_ws: string, fn: (db: unknown) => unknown) => fn({ query: mocks.query }),
}));

import { registerDocumentDelete } from '../../../src/modules/content-library/routes/documentDelete.js';

const WS = '61307c1b-f493-45d2-803d-1250ad26c14c';
const DOC = '158f4127-e973-4f4c-9527-a4d228e71ee7';
async function app(workspace: string | null = WS) {
  const a = Fastify();
  a.addHook('preHandler', async (req) => {
    (req as unknown as { auth: unknown }).auth = workspace
      ? { workspace: { id: workspace }, user: { id: 'u1', email: 'me@example.com' } }
      : {};
  });
  registerDocumentDelete(a);
  await a.ready();
  return a;
}

describe('DELETE /documents/:id', () => {
  beforeEach(() => vi.clearAllMocks());

  it('按会话工作区软删除文档资产，记录删除人与时间，返回 ViewMeta', async () => {
    mocks.query.mockResolvedValue({ rows: [{ id: DOC, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T00:00:00Z' }] });
    const res = await (await app()).inject({ method: 'DELETE', url: `/documents/${DOC}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ data: { id: DOC, deleted: true } });
    expect(res.json().meta).toBeTruthy();

    const [sql, params] = mocks.query.mock.calls[0];
    expect(sql).toMatch(/UPDATE assets a SET is_deleted=true, deleted_at=NOW\(\), deleted_by=\$3/);
    expect(sql).toMatch(/a\.workspace_id=\$1 AND a\.id=\$2 AND a\.is_deleted IS NOT TRUE/);
    // 讨论有自己的节点类型，不能从文档节点入口删掉
    expect(sql).toMatch(/a\.source_kind IS DISTINCT FROM 'discussion'/);
    expect(params).toEqual([WS, DOC, 'me@example.com']);
  });

  it('资产不存在、已删除或属于其他工作区时返回 404', async () => {
    mocks.query.mockResolvedValue({ rows: [] });
    const res = await (await app()).inject({ method: 'DELETE', url: `/documents/${DOC}` });
    expect(res.statusCode).toBe(404);
  });

  it('没有选中工作区时拒绝，不触碰数据', async () => {
    const res = await (await app(null)).inject({ method: 'DELETE', url: `/documents/${DOC}` });
    expect(res.statusCode).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();
  });
});
