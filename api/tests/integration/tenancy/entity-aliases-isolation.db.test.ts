/**
 * ADR-006 P1.2 · 公共主体私有别名隔离集成测试（真库）
 *
 * 验收：
 *   1. 租户 A 给公共主体加的私有别名只落 content_entity_aliases，不写回 content_entities.aliases
 *   2. 租户 A 按私有别名能解析到该公共主体，且合并别名包含私有别名
 *   3. 租户 B 按租户 A 的私有别名查不到，且读该公共主体时看不到租户 A 的私有别名（零泄漏）
 */
import 'dotenv/config';
import pg from 'pg';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  EntityResolver,
  addPrivateEntityAliases,
  listPrivateEntityAliases,
  findEntityIdByPrivateAlias,
} from '../../../src/modules/content-library/index.js';

const WS_A = '11111111-1111-4111-8111-111111111111';
const WS_B = '22222222-2222-4222-8222-222222222222';
const TEST_CANONICAL = `__p12_public_entity_${Date.now()}__`;
const ALIAS_A = '__p12_secret_alias_tenant_a__';
const ALIAS_B = '__p12_secret_alias_tenant_b__';

let pool: pg.Pool;
let createdEntityId: string | null = null;

beforeAll(async () => {
  pool = new pg.Pool({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME || 'author',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD,
  });

  const ins = await pool.query(
    `INSERT INTO content_entities (canonical_name, aliases, entity_type, metadata)
     VALUES ($1, ARRAY['公开简称']::text[], 'company', '{}'::jsonb)
     RETURNING id::text AS id`,
    [TEST_CANONICAL],
  );
  createdEntityId = ins.rows[0].id;
});

afterAll(async () => {
  if (createdEntityId) {
    await pool.query(`DELETE FROM content_entities WHERE id = $1::uuid`, [createdEntityId]);
  }
  await pool.end();
});

describe('P1.2 · 公共主体私有别名隔离（真库）', () => {
  const db = { query: (sql: string, params?: any[]) => pool.query(sql, params) };
  const dummyEmbedding = { embed: async () => [], embedBatch: async () => [] };

  it('租户 A 添加的私有别名不写回 content_entities，且租户 B 不可见', async () => {
    const resolver = new EntityResolver(db, dummyEmbedding);

    const resA = await resolver.resolveAndRegister(
      {
        canonicalName: TEST_CANONICAL,
        aliases: [ALIAS_A],
        entityType: 'company',
        metadata: {},
      },
      { workspaceId: WS_A },
    );
    expect(resA.id).toBe(createdEntityId);
    expect(resA.aliases).toContain('公开简称');
    expect(resA.aliases).toContain(ALIAS_A);

    // 验证 content_entities.aliases 未被污染
    const raw = await pool.query(
      `SELECT aliases FROM content_entities WHERE id = $1::uuid`,
      [createdEntityId],
    );
    expect(raw.rows[0].aliases).toEqual(['公开简称']);

    // 租户 A 用私有别名可反查
    const foundByA = await resolver.findByNameOrAlias(ALIAS_A, WS_A);
    expect(foundByA?.id).toBe(createdEntityId);

    // 租户 B 用租户 A 的私有别名查不到，且读公共主体时看不到 ALIAS_A
    const foundByB = await resolver.findByNameOrAlias(ALIAS_A, WS_B);
    expect(foundByB).toBeNull();
    expect(await findEntityIdByPrivateAlias(db, WS_B, ALIAS_A)).toBeNull();

    const readByB = await resolver.findByNameOrAlias(TEST_CANONICAL, WS_B);
    expect(readByB?.id).toBe(createdEntityId);
    expect(readByB?.aliases).toEqual(['公开简称']);
    expect(readByB?.aliases).not.toContain(ALIAS_A);
  });

  it('租户 B 添加自己的私有别名后，双方各见各的且互不干扰', async () => {
    const added = await addPrivateEntityAliases(db, WS_B, createdEntityId!, [ALIAS_B, ALIAS_B]);
    expect(added).toBe(1);

    expect(await listPrivateEntityAliases(db, WS_A, createdEntityId!)).toEqual([ALIAS_A]);
    expect(await listPrivateEntityAliases(db, WS_B, createdEntityId!)).toEqual([ALIAS_B]);
    expect(await findEntityIdByPrivateAlias(db, WS_B, ALIAS_B)).toBe(createdEntityId);
    expect(await findEntityIdByPrivateAlias(db, WS_A, ALIAS_B)).toBeNull();
  });
});
