/**
 * ADR-006 CEO 信噪比审计 · P0-G2 / G3 / G4 · Boardroom service
 *
 * G2：`updateDirector` / `deleteDirector` / `updateConcernStatus` 三条写语句
 * 原本只按 id 过滤。应用以超级用户连库、RLS 被绕过，任一工作区可以凭 id
 * 改或删其他工作区的董事与关切。这里锁定三条语句都带 workspace 条件，
 * 且缺少 workspace 时不发出任何写语句（`ceoWorkspaceGuard` 缺 workspace 时放行，
 * 不能作为写隔离保障）。
 *
 * G3 / G4 的用例在各自 goal 中追加。
 */
import { describe, it, expect, vi } from 'vitest';
import {
  updateDirector,
  deleteDirector,
  updateConcernStatus,
} from '../../../src/modules/ceo/rooms/boardroom/service.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const ID = 'cccccccc-cccc-cccc-cccc-cccccccccccc';

type Responder = (sql: string, params: unknown[]) => { rows: any[]; rowCount?: number } | undefined;

function makeDeps(respond: Responder = () => undefined) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    return respond(sql, params) ?? { rows: [], rowCount: 0 };
  });
  const deps: any = { db: { query }, llm: { isAvailable: () => false } };
  return { deps, calls };
}

describe('P0-G2 · Boardroom 写路径 workspace 隔离', () => {
  it('updateDirector 的 UPDATE 带 workspace 条件，workspace 是最后一个参数', async () => {
    const { deps, calls } = makeDeps(() => ({ rows: [{ id: ID }] }));
    const r = await updateDirector(deps, WS, ID, { name: '张三' });
    expect(r.ok, '应更新成功').toBe(true);
    expect(calls).toHaveLength(1);
    const { sql, params } = calls[0];
    expect(sql).toContain('ceo_directors');
    expect(sql).toMatch(/WHERE\s+id\s*=\s*\$\d+\s+AND\s+workspace_id\s*=\s*\$\d+/);
    expect(params).toEqual(['张三', ID, WS]);
  });

  it('deleteDirector 的 DELETE 带 workspace 条件', async () => {
    const { deps, calls } = makeDeps(() => ({ rows: [{ id: ID }] }));
    const r = await deleteDirector(deps, WS, ID);
    expect(r.ok, '应删除成功').toBe(true);
    expect(calls[0].sql).toMatch(
      /DELETE\s+FROM\s+ceo_directors[\s\S]*WHERE\s+id\s*=\s*\$1\s+AND\s+workspace_id\s*=\s*\$2/,
    );
    expect(calls[0].params).toEqual([ID, WS]);
  });

  it('updateConcernStatus 的 UPDATE 带 workspace 条件', async () => {
    const { deps, calls } = makeDeps(() => ({ rows: [{ id: ID }] }));
    const r = await updateConcernStatus(deps, WS, ID, { status: 'answered', resolution: '已回复' });
    expect(r.ok, '应更新成功').toBe(true);
    expect(calls[0].sql).toContain('ceo_director_concerns');
    expect(calls[0].sql).toMatch(/WHERE\s+id\s*=\s*\$3\s+AND\s+workspace_id\s*=\s*\$4/);
    expect(calls[0].params).toEqual(['answered', '已回复', ID, WS]);
  });

  it('属于其他 workspace 的 id 一律按 not found 处理', async () => {
    const { deps } = makeDeps(() => ({ rows: [] }));
    expect(await updateDirector(deps, WS, ID, { name: 'x' })).toEqual({ ok: false, error: 'not found' });
    expect(await deleteDirector(deps, WS, ID)).toEqual({ ok: false, error: 'not found' });
    expect(await updateConcernStatus(deps, WS, ID, { status: 'answered' })).toEqual({ ok: false, error: 'not found' });
  });

  it('缺少 workspace 时不发出任何写语句', async () => {
    const { deps, calls } = makeDeps(() => ({ rows: [{ id: ID }] }));
    const a = await updateDirector(deps, null as any, ID, { name: 'x' });
    const b = await deleteDirector(deps, null as any, ID);
    const c = await updateConcernStatus(deps, null as any, ID, { status: 'answered' });
    expect([a.ok, b.ok, c.ok]).toEqual([false, false, false]);
    expect([a.error, b.error, c.error]).toEqual(['workspace required', 'workspace required', 'workspace required']);
    expect(calls, '缺少 workspace 仍发出了写语句').toEqual([]);
  });

  it('状态白名单与空字段校验保持不变，且不发出查询', async () => {
    const { deps, calls } = makeDeps(() => ({ rows: [{ id: ID }] }));
    expect(await updateConcernStatus(deps, WS, ID, { status: 'bogus' })).toEqual({ ok: false, error: 'invalid status' });
    expect(await updateDirector(deps, WS, ID, {})).toEqual({ ok: false, error: 'no fields to update' });
    expect(calls).toEqual([]);
  });
});
