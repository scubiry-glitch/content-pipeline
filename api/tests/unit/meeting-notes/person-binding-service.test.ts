/** 登录账号 ↔ 花名册人物绑定（ADR-006 整合工作台「我是谁」） */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getBoundPerson, setBoundPerson, PersonNotInWorkspaceError } from '../../../src/modules/meeting-notes/review/personBindingService.js';

const WS = '61307c1b-f493-45d2-803d-1250ad26c14d';
const USER = '0f1c7d1e-6a2b-4a3e-9d2a-9f1d4a2b3c4d';
const PERSON = 'b3f0d8b6-2a6c-4c1e-9a0e-5f6d7c8b9a1e';
const db = { query: vi.fn() };

describe('getBoundPerson', () => {
  beforeEach(() => vi.clearAllMocks());

  it('按工作区 + 账号读出绑定的人物及姓名、别名', async () => {
    db.query.mockResolvedValue({ rows: [{ person_id: PERSON, canonical_name: '张三', aliases: ['老张'], created_at: new Date('2026-12-20T00:00:00Z') }] });
    const person = await getBoundPerson(db, WS, USER);
    expect(person).toEqual({ personId: PERSON, canonicalName: '张三', aliases: ['老张'], createdAt: '2026-12-20T00:00:00.000Z' });
    expect(db.query.mock.calls[0][0]).toMatch(/b\.workspace_id=\$1 AND b\.user_id=\$2/);
    expect(db.query.mock.calls[0][1]).toEqual([WS, USER]);
  });

  it('未绑定返回 null', async () => {
    db.query.mockResolvedValue({ rows: [] });
    expect(await getBoundPerson(db, WS, USER)).toBeNull();
  });
});

describe('setBoundPerson', () => {
  beforeEach(() => vi.clearAllMocks());

  it('绑定：只接受本工作区花名册里的人物，重复绑定覆盖为新人物', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [{ person_id: PERSON, created_at: new Date('2026-12-21T00:00:00Z') }] })
      .mockResolvedValueOnce({ rows: [{ canonical_name: '张三', aliases: ['老张'] }] });
    const person = await setBoundPerson(db, WS, USER, PERSON);
    expect(person).toEqual({ personId: PERSON, canonicalName: '张三', aliases: ['老张'], createdAt: '2026-12-21T00:00:00.000Z' });
    const [upsert, params] = db.query.mock.calls[0];
    expect(upsert).toMatch(/INSERT INTO mn_user_person_bindings \(workspace_id, user_id, person_id\)/);
    expect(upsert).toMatch(/SELECT \$1, \$2, p\.id FROM mn_people p WHERE p\.workspace_id=\$1 AND p\.id=\$3/);
    expect(upsert).toMatch(/ON CONFLICT \(workspace_id, user_id\) DO UPDATE SET person_id=EXCLUDED\.person_id/);
    expect(params).toEqual([WS, USER, PERSON]);
  });

  it('人物不在本工作区时抛 PersonNotInWorkspaceError，不写任何行', async () => {
    db.query.mockResolvedValueOnce({ rows: [] });
    await expect(setBoundPerson(db, WS, USER, PERSON)).rejects.toBeInstanceOf(PersonNotInWorkspaceError);
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it('传入 null 解除绑定', async () => {
    db.query.mockResolvedValueOnce({ rows: [] });
    expect(await setBoundPerson(db, WS, USER, null)).toBeNull();
    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toMatch(/DELETE FROM mn_user_person_bindings WHERE workspace_id=\$1 AND user_id=\$2/);
    expect(params).toEqual([WS, USER]);
  });
});
