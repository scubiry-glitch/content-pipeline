/**
 * 旧专家库并入 expert-library 模块（ADR-007 G2.4a）
 *
 * 验证目标:
 *   1) legacyRowToProfile: 旧行 → 合法 ExpertProfile（过 assertExpertProfile），expert_id 确定，幂等
 *   2) 角色归一: angle 'reader' → reader_rep；四个角色原样；challenger/expander → domain_expert
 *   3) listExpertsByRole: 只返回 display_metadata.role 合法的行，默认过滤 is_active
 *   4) GET /api/v1/expert-library/experts?role=reader_rep 走 display_metadata.role；非法 role → 400
 */
import { assertExpertProfile } from '../../src/modules/expert-library/expertProfileDb.js';
import { describe, it, expect, vi } from 'vitest';

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock('../../src/db/connection.js', () => ({ query: queryMock, getClient: vi.fn() }));
vi.mock('../../src/middleware/auth.js', () => ({ authenticate: async () => {} }));

import { assertExpertProfile } from '../../src/modules/expert-library/expertProfileDb.js';
import {
  legacyRowToProfile, listExpertsByRole, insertLegacyProfile, normalizeRole, assertExpertProfile,
} from '../../src/modules/expert-library/legacyRoles.js';
import { assertExpertProfile } from '../../src/modules/expert-library/expertProfileDb.js';
import { createRouter } from '../../src/modules/expert-library/router.js';
import { assertExpertProfile } from '../../src/modules/expert-library/expertProfileDb.js';
import { assertExpertProfile as assertFromIndex } from '../../src/modules/expert-library/index.js';

describe('legacyRoles · 旧行 → Profile', () => {
  it('experts 行：产出合法 profile，名片信息进 display_metadata', () => {
    const p = legacyRowToProfile({
      table: 'experts', role: 'challenger', id: 'a1b2c3d4-0000-4000-8000-000000000000',
      name: '张明教授', title: '教授', company: null, domain: '房地产经济', bio: '研究房地产周期。', status: 'active',
    });
    expect(assertExpertProfile(p)).toBe(true);
    expect(p.expert_id).toMatch(/^legacy-expert-a1b2c3d4-[0-9a-f-]+$/);
    expect(p.expert_id.endsWith('-')).toBe(false);
    expect(p.expert_id.length).toBeLessThanOrEqual(50);
    expect(p.domain).toEqual(['房地产经济']);
    expect(p.display_metadata).toMatchObject({ source: 'legacy', legacy_table: 'experts', role: 'domain_expert', legacy_role: 'challenger', title: '教授', bio: '研究房地产周期。' });
    expect(p.method.reasoning).toContain('教授');
  });

  it('expert_library 行：role 原样进 display_metadata，system_prompt 成为 persona.style', () => {
    const p = legacyRowToProfile({
      table: 'expert_library', role: 'reader_rep', id: 'expert_general_reader', name: '张读者', title: '用户体验专家',
      domains: ['通用', '阅读'], bio: '资深编辑', system_prompt: '你是一位代表读者视角的专家', expertise_level: 5, status: 'active',
    });
    expect(assertExpertProfile(p)).toBe(true);
    expect(p.display_metadata.role).toBe('reader_rep');
    expect(p.persona.style).toBe('你是一位代表读者视角的专家');
    expect(p.output_schema.sections).toContain('流畅度');
    expect(p.domain).toEqual(['通用', '阅读']);
  });

  it('pg 返回 "{a,b}" 字面量也能拆成数组；同一行两次结果一致', () => {
    const row = { table: 'expert_library' as const, role: 'fact_checker', id: 'x', name: '陈事实', domains: '{数据, 核查}' };
    const a = legacyRowToProfile(row);
    const b = legacyRowToProfile(row);
    expect(a.domain).toEqual(['数据', '核查']);
    expect(a.expert_id).toBe(b.expert_id);
  });

  it('normalizeRole: reader → reader_rep，四角色原样，其它 → domain_expert', () => {
    expect(normalizeRole('reader')).toBe('reader_rep');
    expect(normalizeRole('logic_checker')).toBe('logic_checker');
    expect(normalizeRole('expander')).toBe('domain_expert');
    expect(normalizeRole(null)).toBe('domain_expert');
  });
});

describe('legacyRoles · listExpertsByRole / insertLegacyProfile', () => {
  it('只返回角色合法的行，不带 role 时不过滤角色，默认带 is_active', async () => {
    const db = { query: vi.fn().mockResolvedValue({ rows: [
      { expert_id: 'a', name: 'A', display_metadata: { role: 'reader_rep', title: '读者甲' }, domain: ['阅读'], persona: { style: 'x', tone: '', bias: [] } },
      { expert_id: 'b', name: 'B', display_metadata: { role: 'not_a_role' } },
      { expert_id: 'c', name: 'C', display_metadata: {} },
    ] }) };
    const list = await listExpertsByRole(db);
    expect(db.query.mock.calls[0][0]).toContain('is_active = true');
    expect(list.map((e) => e.expert_id)).toEqual(['a']);
    expect(list[0].title).toBe('读者甲');

    await listExpertsByRole(db, 'fact_checker', { includeInactive: true });
    expect(db.query.mock.calls[1][0]).toContain("display_metadata->>'role' = $1");
    expect(db.query.mock.calls[1][0]).not.toContain('is_active');
    expect(db.query.mock.calls[1][1]).toEqual(['fact_checker']);
  });

  it('insertLegacyProfile: INSERT … ON CONFLICT DO NOTHING，按 rowCount 判断 inserted / skipped', async () => {
    const db = { query: vi.fn().mockResolvedValueOnce({ rows: [], rowCount: 1 }).mockResolvedValueOnce({ rows: [], rowCount: 0 }) };
    const p = legacyRowToProfile({ table: 'experts', role: null, id: 'id1', name: 'N' });
    expect(await insertLegacyProfile(db, p)).toBe('inserted');
    expect(await insertLegacyProfile(db, p)).toBe('skipped');
    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toContain('ON CONFLICT (expert_id) DO NOTHING');
    expect(params[0]).toBe(p.expert_id);
    expect(JSON.parse(params[10])).toMatchObject({ source: 'legacy' });
  });
});

describe('router · GET /experts?role=', () => {
  it('带 role 走 display_metadata.role，返回 title/role/domain/bio', async () => {
    const db = { query: vi.fn().mockResolvedValue({ rows: [
      { expert_id: 'legacy-reader', name: '张读者', display_metadata: { role: 'reader_rep', title: '用户体验专家', bio: '资深编辑' }, domain: ['阅读'] },
    ] }) };
    const engine = { getDeps: () => ({ db }), listExperts: vi.fn() };
    // 动态 import：静态 import 时本文件里的 inject 会挂住（原因未查明，见 007-execution-progress.md）
    const { createRouter } = await import('../../src/modules/expert-library/router.js');
    const fastify = (await import('fastify')).default();
    await fastify.register(createRouter(engine as any));
    const res = await fastify.inject({ method: 'GET', url: '/experts?role=reader_rep' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(1);
    expect(body.experts[0]).toMatchObject({ expert_id: 'legacy-reader', title: '用户体验专家', role: 'reader_rep', bio: '资深编辑' });
    expect(body.experts[0]).not.toHaveProperty('profile');
    expect(db.query.mock.calls[0][0]).toContain("display_metadata->>'role' = $1");

    const bad = await fastify.inject({ method: 'GET', url: '/experts?role=nope' });
    expect(bad.statusCode).toBe(400);
    await fastify.close();
  });
});

describe('module index', () => {
  it('旧消费者要用的东西都从 index 导出', async () => {
    const idx = await import('../../src/modules/expert-library/index.js');
    const assertFromIndex = idx.assertExpertProfile;
    expect(idx.listExpertsByRole).toBe(listExpertsByRole);
    expect(idx.buildSystemPrompt).toBeTypeOf('function');
    expect(idx.getExpertEngine).toBeTypeOf('function');
    expect(typeof assertFromIndex).toBe('function');
    expect(assertFromIndex).toBe(assertExpertProfile);
  });
});
