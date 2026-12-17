/**
 * scope/scopeService — CRUD 与 membership 基本行为
 */
import { describe, it, expect, vi } from 'vitest';
import { ScopeService } from '../../../src/modules/meeting-notes/scope/scopeService.js';

function mockDeps() {
  const query = vi.fn();
  return { deps: { db: { query } } as any, query };
}

function scopeRow(over: any = {}) {
  return {
    id: 's1', kind: 'project', slug: 'p-ai-q2', name: 'AI Q2',
    status: 'active', steward_person_ids: [], description: null,
    metadata: {}, created_at: '2026-04-24', updated_at: '2026-04-24',
    ...over,
  };
}

describe('ScopeService.list', () => {
  it('lists without filter', async () => {
    const { deps, query } = mockDeps();
    query.mockResolvedValueOnce({ rows: [scopeRow(), scopeRow({ id: 's2', slug: 'p-hw' })] });
    const svc = new ScopeService(deps);
    const rows = await svc.list();
    expect(rows).toHaveLength(2);
    expect(query.mock.calls[0][0]).toContain('ORDER BY s.created_at DESC');
    expect(query.mock.calls[0][0]).not.toContain('WHERE');
  });

  it('applies kind and status filters', async () => {
    const { deps, query } = mockDeps();
    query.mockResolvedValueOnce({ rows: [] });
    const svc = new ScopeService(deps);
    await svc.list({ kind: 'project', status: 'active' });
    expect(query.mock.calls[0][0]).toContain('kind = $1');
    expect(query.mock.calls[0][0]).toContain('status = $2');
    expect(query.mock.calls[0][1]).toEqual(['project', 'active']);
  });
});

describe('ScopeService.create / update', () => {
  it('create inserts with defaults', async () => {
    const { deps, query } = mockDeps();
    query.mockResolvedValueOnce({ rows: [scopeRow({ id: 'new', name: 'New' })] });
    const svc = new ScopeService(deps);
    const r = await svc.create({ kind: 'project', slug: 'new', name: 'New' });
    expect(r.id).toBe('new');
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('INSERT INTO mn_scopes');
    // defaults: status='active', steward_person_ids=[], description=null, metadata={}
    expect(params[3]).toBe('active');
    expect(params[4]).toEqual([]);
  });

  it('update builds dynamic SET; empty patch returns getById', async () => {
    const { deps, query } = mockDeps();
    // empty patch → getById fetch only
    query.mockResolvedValueOnce({ rows: [scopeRow()] });
    const svc = new ScopeService(deps);
    const r = await svc.update('s1', {});
    expect(r?.id).toBe('s1');
    expect(query.mock.calls[0][0]).toContain('WHERE id = $1');
  });

  it('update with fields builds SET clause', async () => {
    const { deps, query } = mockDeps();
    query.mockResolvedValueOnce({ rows: [scopeRow({ name: 'Renamed' })] });
    const svc = new ScopeService(deps);
    await svc.update('s1', { name: 'Renamed', status: 'archived' });
    const sql = query.mock.calls[0][0];
    expect(sql).toContain('name = $1');
    expect(sql).toContain('status = $2');
    expect(sql).toContain('WHERE id = $3');
  });
});

describe('ScopeService.membership', () => {
  it('bind is idempotent via ON CONFLICT', async () => {
    const { deps, query } = mockDeps();
    // 049 起 bindMeeting 先 getById 判 kind：project 走替换（DELETE）→ INSERT → markDirty
    query.mockResolvedValueOnce({ rows: [scopeRow()] });
    query.mockResolvedValue({ rows: [] });
    const svc = new ScopeService(deps);
    await svc.bindMeeting('s1', 'm1', { reason: 'initial' });
    const insert = query.mock.calls.map((c: any[]) => c[0] as string).find((q) => q.includes('INSERT INTO mn_scope_members'));
    expect(insert).toContain('ON CONFLICT (scope_id, meeting_id) DO NOTHING');
  });

  it('listMeetings returns ordered ids', async () => {
    const { deps, query } = mockDeps();
    query.mockResolvedValueOnce({ rows: [{ meeting_id: 'm2' }, { meeting_id: 'm1' }] });
    const svc = new ScopeService(deps);
    const ids = await svc.listMeetings('s1');
    expect(ids).toEqual(['m2', 'm1']);
  });
});

describe('ScopeService.bindMeeting · client 多绑定（049）', () => {
  it('client kind 默认不删同 kind 旧绑定（添加语义）', async () => {
    const { deps, query } = mockDeps();
    query.mockResolvedValueOnce({ rows: [scopeRow({ id: 'c1', kind: 'client' })] }); // getById
    query.mockResolvedValue({ rows: [] });
    const svc = new ScopeService(deps);
    await svc.bindMeeting('c1', 'm1');
    const sqls = query.mock.calls.map((c: any[]) => c[0] as string);
    expect(sqls.filter((q) => q.includes('DELETE FROM mn_scope_members'))).toHaveLength(0);
    expect(sqls.some((q) => q.includes('INSERT INTO mn_scope_members'))).toBe(true);
  });

  it('project kind 默认替换同 kind 旧绑定并标记 dirty', async () => {
    const { deps, query } = mockDeps();
    query.mockResolvedValueOnce({ rows: [scopeRow()] }); // getById → project
    query.mockResolvedValueOnce({ rows: [{ scope_id: 'p-old' }] }); // DELETE ... RETURNING
    query.mockResolvedValue({ rows: [] });
    const svc = new ScopeService(deps);
    await svc.bindMeeting('p1', 'm1');
    const sqls = query.mock.calls.map((c: any[]) => c[0] as string);
    expect(sqls.filter((q) => q.includes('DELETE FROM mn_scope_members'))).toHaveLength(1);
    const dirtyCall = query.mock.calls.find((c: any[]) => (c[0] as string).includes('dirty_at = NOW()') && c[1]?.[0] === 'p-old');
    expect(dirtyCall).toBeTruthy();
    expect(dirtyCall![1][1]).toContain('replaced');
  });

  it('client kind + opts.replace=true 显式替换', async () => {
    const { deps, query } = mockDeps();
    query.mockResolvedValueOnce({ rows: [scopeRow({ id: 'c1', kind: 'client' })] }); // getById
    query.mockResolvedValueOnce({ rows: [{ scope_id: 'c-old' }] }); // DELETE ... RETURNING
    query.mockResolvedValue({ rows: [] });
    const svc = new ScopeService(deps);
    await svc.bindMeeting('c1', 'm1', { replace: true });
    const sqls = query.mock.calls.map((c: any[]) => c[0] as string);
    expect(sqls.filter((q) => q.includes('DELETE FROM mn_scope_members'))).toHaveLength(1);
  });

  it('scope 不存在时抛错', async () => {
    const { deps, query } = mockDeps();
    query.mockResolvedValueOnce({ rows: [] }); // getById
    const svc = new ScopeService(deps);
    await expect(svc.bindMeeting('nope', 'm1')).rejects.toThrow('scope not found');
  });
});

it('确认工作区建议时仅允许升级同工作区未锁定的自动关系', async () => {
  const { deps, query } = mockDeps();
  query.mockResolvedValueOnce({ rows: [scopeRow()] }).mockResolvedValue({rows:[]});
  await new ScopeService(deps).bindMeeting('s1', 'm1', {
    workspaceId: 'w',
    reason: 'suggestion-accepted',
    boundBy: 'u',
  });
  const [sql, args] = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO mn_scope_members'))!;
  expect(sql).toContain('DO UPDATE');
  expect(sql).toContain('mn_scope_members.bound_by IS NULL');
  expect(sql).toContain("mn_scope_members.reason='adr008:classification:v1'");
  expect(sql).toContain('mn_scope_members.workspace_id');
  expect(args).toContain('w');
});
