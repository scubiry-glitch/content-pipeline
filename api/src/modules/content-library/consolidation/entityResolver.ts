// Layer 1: 实体归一化与注册 (← Mem0 + Hindsight Entity Summaries)
// 实体去重、别名合并、全局注册

import type { DatabaseAdapter, EmbeddingAdapter, ContentEntity } from '../types.js';
import { addPrivateEntityAliases, getMergedEntityAliases } from './entityAliases.js';

import { observeEntity } from '../facets/repository.js';

export interface ResolveEntityOptions {
  sourceAssetId?: string;
  /** 租户 workspaceId；传入时私有别名只写 content_entity_aliases，不写回 content_entities */
  workspaceId?: string | null;
}

export class EntityResolver {
  private db: DatabaseAdapter;
  private embedding: EmbeddingAdapter;

  constructor(db: DatabaseAdapter, embedding: EmbeddingAdapter) {
    this.db = db;
    this.embedding = embedding;
  }

  /** 解析实体并注册到全局注册表，返回已有或新建的实体 */
  async resolveAndRegister(
    entity: Omit<ContentEntity, 'id' | 'createdAt' | 'updatedAt'>,
    opts?: ResolveEntityOptions,
  ): Promise<ContentEntity> {
    let workspaceId = opts?.workspaceId?.trim();
    if (!workspaceId && opts?.sourceAssetId) {
      const src = await this.db.query('SELECT workspace_id FROM assets WHERE id=$1', [opts.sourceAssetId]);
      workspaceId = src.rows[0]?.workspace_id;
    }
    if (!workspaceId) return this.resolveEntity(entity, null);
    const resolve = async (db: DatabaseAdapter) => {
      const result = await new EntityResolver(db, this.embedding).resolveEntity(entity, workspaceId);
      await observeEntity(db, workspaceId, result.id);
      return result;
    };
    return this.db.withWorkspace ? this.db.withWorkspace(workspaceId, resolve) : resolve(this.db);
  }

  private async resolveEntity(
    entity: Omit<ContentEntity, 'id' | 'createdAt' | 'updatedAt'>, workspaceId: string | null,
  ): Promise<ContentEntity> {

    // Step 1: 尝试精确匹配 (canonical_name、公共 aliases、或当前租户私有 aliases)
    const exact = await this.findByNameOrAlias(entity.canonicalName, workspaceId);
    if (exact) {
      if (workspaceId) {
        await addPrivateEntityAliases(this.db, workspaceId, exact.id, entity.aliases);
        exact.aliases = await getMergedEntityAliases(this.db, workspaceId, exact.id, exact.aliases);
      } else {
        await this.mergeAliases(exact.id, entity.aliases);
      }
      return exact;
    }

    // Step 2: 尝试模糊匹配别名
    for (const alias of entity.aliases) {
      const found = await this.findByNameOrAlias(alias, workspaceId);
      if (found) {
        const extra = [entity.canonicalName, ...entity.aliases].filter((a) => a !== found.canonicalName);
        if (workspaceId) {
          await addPrivateEntityAliases(this.db, workspaceId, found.id, extra);
          found.aliases = await getMergedEntityAliases(this.db, workspaceId, found.id, found.aliases);
        } else {
          await this.mergeAliases(found.id, [entity.canonicalName, ...entity.aliases]);
        }
        return found;
      }
    }

    // Step 3: 注册新实体
    return this.registerNew(entity, workspaceId);
  }

  async findByNameOrAlias(name: string, workspaceId?: string | null): Promise<ContentEntity | null> {
    const ws = workspaceId?.trim() || null;
    const result = ws
      ? await this.db.query(
          `SELECT e.*
             FROM content_entities e
            WHERE e.canonical_name = $1
               OR $1 = ANY(e.aliases)
               OR EXISTS (
                 SELECT 1 FROM content_entity_aliases a
                  WHERE a.entity_id = e.id
                    AND a.workspace_id = $2::uuid
                    AND a.alias = $1
               )
            LIMIT 1`,
          [name, ws],
        )
      : await this.db.query(
          `SELECT * FROM content_entities
           WHERE canonical_name = $1 OR $1 = ANY(aliases)
           LIMIT 1`,
          [name],
        );

    if (result.rows.length === 0) return null;

    const row = result.rows[0];
    const publicAliases: string[] = row.aliases || [];
    const aliases = ws
      ? await getMergedEntityAliases(this.db, ws, row.id, publicAliases)
      : publicAliases;

    return {
      id: row.id,
      canonicalName: row.canonical_name,
      aliases,
      entityType: row.entity_type,
      taxonomyDomainId: row.taxonomy_domain_id,
      metadata: row.metadata || {},
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  private async mergeAliases(entityId: string, newAliases: string[]): Promise<void> {
    if (newAliases.length === 0) return;

    // 使用 array_cat + array_distinct 合并（仅无 workspaceId 的遗留调用路径）
    await this.db.query(
      `UPDATE content_entities
       SET aliases = (
         SELECT ARRAY(SELECT DISTINCT unnest(array_cat(aliases, $2::text[])))
       ),
       updated_at = NOW()
       WHERE id = $1`,
      [entityId, newAliases]
    );
  }

  private async registerNew(
    entity: Omit<ContentEntity, 'id' | 'createdAt' | 'updatedAt'>,
    workspaceId: string | null,
  ): Promise<ContentEntity> {
    // 生成 embedding 用于语义匹配
    let embeddingVector: number[] | null = null;
    try {
      embeddingVector = await this.embedding.embed(entity.canonicalName);
    } catch {
      // embedding 失败不阻塞注册
    }

    if (workspaceId) {
      // 有租户上下文：不把租户私有别名写回公共 content_entities.aliases
      const result = await this.db.query(
        `INSERT INTO content_entities (canonical_name, aliases, entity_type, taxonomy_domain_id, metadata, embedding)
         VALUES ($1, ARRAY[]::text[], $2, $3, $4, $5)
         ON CONFLICT (canonical_name) DO UPDATE SET updated_at = NOW()
         RETURNING *`,
        [
          entity.canonicalName,
          entity.entityType,
          entity.taxonomyDomainId || null,
          JSON.stringify(entity.metadata),
          Array.isArray(embeddingVector) && embeddingVector.length > 0 ? JSON.stringify(embeddingVector) : null,
        ],
      );
      const row = result.rows[0];
      await addPrivateEntityAliases(this.db, workspaceId, row.id, entity.aliases);
      const merged = await getMergedEntityAliases(this.db, workspaceId, row.id, row.aliases || []);
      return {
        id: row.id,
        canonicalName: row.canonical_name,
        aliases: merged,
        entityType: row.entity_type,
        taxonomyDomainId: row.taxonomy_domain_id,
        metadata: row.metadata || {},
        createdAt: new Date(row.created_at),
        updatedAt: new Date(row.updated_at),
      };
    }

    const result = await this.db.query(
      `INSERT INTO content_entities (canonical_name, aliases, entity_type, taxonomy_domain_id, metadata, embedding)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (canonical_name) DO UPDATE SET
         aliases = (SELECT ARRAY(SELECT DISTINCT unnest(array_cat(content_entities.aliases, $2::text[])))),
         updated_at = NOW()
       RETURNING *`,
      [
        entity.canonicalName,
        entity.aliases,
        entity.entityType,
        entity.taxonomyDomainId || null,
        JSON.stringify(entity.metadata),
        Array.isArray(embeddingVector) && embeddingVector.length > 0 ? JSON.stringify(embeddingVector) : null,
      ]
    );

    const row = result.rows[0];
    return {
      id: row.id,
      canonicalName: row.canonical_name,
      aliases: row.aliases || [],
      entityType: row.entity_type,
      taxonomyDomainId: row.taxonomy_domain_id,
      metadata: row.metadata || {},
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }
}
