// api/src/modules/content-library/facts/ingestFacts.ts
// Content Library 统一的 content_facts 写入接口（ADR-006 P0.7）
//
// 所有外部模块（如 App 1 meeting-notes）不再直接执行 INSERT/DELETE content_facts，
// 统一通过本接口完成：清理同源旧行 → 校验与去重 → 实体解析 → 来源与 taxonomy 标注 → 落库。

import { isValidTaxonomyCode } from '../wiki/wikiFrontmatter.js';

export interface IngestFactsQueryClient {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
}

export interface IngestFactInput {
  /** 可选稳定 UUID；传入时走 ON CONFLICT (id) DO NOTHING */
  id?: string | null;
  subject?: string | null;
  predicate?: string | null;
  object?: string | null;
  confidence?: number;
  /** 可选分类码（validateTaxonomy=true 时按 84 个 L2 校验，不合法回退 'E99.OTHER'） */
  taxonomyCode?: string | null;
  /** 已解析的实体 ID（可选；未传时可由 source.resolveEntityId 补齐） */
  subjectEntityId?: string | null;
  objectEntityId?: string | null;
  /** 引文 */
  quote?: string | null;
  /** 转写轮次锚点 */
  anchorTurns?: number[];
  /** 附加到该条 context 的额外字段 */
  extraContext?: Record<string, unknown>;
}

export interface IngestFactsSource {
  /** 归属 asset / meeting ID，写入 content_facts.asset_id */
  assetId: string;
  /** 来源标签，写入 context.source（如 'staged' | 'claude_cli' | 'API Oneshot'） */
  sourceTag: string;
  /**
   * 写入前清理旧行时匹配的 context->>'source' 列表：
   * - 未传：默认 [sourceTag]
   * - 传 []：不清理旧行（追加模式）
   */
  replaceSourceTags?: string[];
  /** 是否校验并写入 context.taxonomy_code（默认 false） */
  validateTaxonomy?: boolean;
  /** 合并到每条 context 的公共字段（如 { meetingId, stage, runId }） */
  baseContext?: Record<string, unknown>;
  /** 批内去重（按 id 或 (subject, predicate, object) 归一化键），默认 true */
  dedupe?: boolean;
  /** 可选实体解析器：当输入未显式给出 subjectEntityId/objectEntityId 时尝试解析 */
  resolveEntityId?: (name: string) => string | null;
  /** 是否在 context 中显式附带 subjectEntityId / objectEntityId 字段（默认 false，仅在有值或为 true 时附带） */
  includeEntityIds?: boolean;
}

export interface IngestFactsResult {
  inserted: number;
  deleted: number;
  skipped: number;
  errors: string[];
}

const TAXONOMY_FALLBACK = 'E99.OTHER';

function clamp(v: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

function normalizeKeyPart(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * 写入 content_facts 的唯一合法入口（App 2 公开契约）。
 * 注：workspaceId 为必填显式参数（允许 null 兼容尚未补 workspace_id 列的遗留调用方；
 * 隔离线 T2 给 content_facts 补齐 workspace_id 列后将直接由此处写入）。
 */
export async function ingestFacts(
  tx: IngestFactsQueryClient,
  workspaceId: string | null,
  facts: IngestFactInput[],
  source: IngestFactsSource,
): Promise<IngestFactsResult> {
  const assetId = String(source?.assetId ?? '').trim();
  const sourceTag = String(source?.sourceTag ?? '').trim();
  if (!assetId) {
    throw new Error('[content-library/ingestFacts] source.assetId is required');
  }
  if (!sourceTag) {
    throw new Error('[content-library/ingestFacts] source.sourceTag is required');
  }

  const replaceTags =
    source.replaceSourceTags !== undefined ? source.replaceSourceTags : [sourceTag];
  const dedupe = source.dedupe !== false;
  const validateTaxonomy = source.validateTaxonomy === true;
  const errors: string[] = [];

  // 1. 清理同 asset 同源旧行
  let deleted = 0;
  if (replaceTags.length === 1) {
    try {
      const r = await tx.query(
        `DELETE FROM content_facts WHERE asset_id = $1 AND context->>'source' = $2 RETURNING id`,
        [assetId, replaceTags[0]],
      );
      deleted = r.rowCount ?? r.rows?.length ?? 0;
    } catch (e: any) {
      errors.push(`facts.cleanup: ${e?.message ?? String(e)}`);
    }
  } else if (replaceTags.length > 1) {
    try {
      const r = await tx.query(
        `DELETE FROM content_facts
          WHERE asset_id = $1
            AND context->>'source' = ANY($2::text[])
          RETURNING id`,
        [assetId, replaceTags],
      );
      deleted = r.rowCount ?? r.rows?.length ?? 0;
    } catch (e: any) {
      errors.push(`facts.cleanup: ${e?.message ?? String(e)}`);
    }
  }

  // 2. 校验、去重、实体解析与落库
  const seenKeys = new Set<string>();
  let inserted = 0;
  let skipped = 0;

  for (const f of facts ?? []) {
    const subject = String(f?.subject ?? '').trim();
    const predicate = String(f?.predicate ?? '').trim();
    const object = String(f?.object ?? '').trim();
    if (!subject || !predicate || !object) {
      skipped += 1;
      continue;
    }

    const factId = f?.id ? String(f.id).trim() : null;
    if (dedupe) {
      const dedupeKey = factId
        ? `id:${factId}`
        : `spo:${normalizeKeyPart(subject)}|${normalizeKeyPart(predicate)}|${normalizeKeyPart(object)}`;
      if (seenKeys.has(dedupeKey)) {
        skipped += 1;
        continue;
      }
      seenKeys.add(dedupeKey);
    }

    const confidence = clamp(Number(f?.confidence ?? 0.5), 0, 1, 0.5);

    const resolvedSubjectEntityId =
      f.subjectEntityId !== undefined
        ? f.subjectEntityId
        : source.resolveEntityId
          ? source.resolveEntityId(subject)
          : undefined;
    const resolvedObjectEntityId =
      f.objectEntityId !== undefined
        ? f.objectEntityId
        : source.resolveEntityId
          ? source.resolveEntityId(object)
          : undefined;

    const context: Record<string, unknown> = {
      ...(source.baseContext ?? {}),
      source: sourceTag,
    };

    if (f.anchorTurns !== undefined) {
      context.anchorTurns = f.anchorTurns;
    }
    if (f.quote !== undefined) {
      context.quote = typeof f.quote === 'string' ? f.quote : null;
    }
    if (validateTaxonomy) {
      const rawCode = typeof f.taxonomyCode === 'string' ? f.taxonomyCode.trim() : '';
      context.taxonomy_code =
        rawCode && isValidTaxonomyCode(rawCode) ? rawCode : TAXONOMY_FALLBACK;
    } else if (f.taxonomyCode) {
      context.taxonomy_code = f.taxonomyCode;
    }
    if (source.includeEntityIds || resolvedSubjectEntityId !== undefined) {
      context.subjectEntityId = resolvedSubjectEntityId ?? null;
    }
    if (source.includeEntityIds || resolvedObjectEntityId !== undefined) {
      context.objectEntityId = resolvedObjectEntityId ?? null;
    }
    if (f.extraContext) {
      Object.assign(context, f.extraContext);
    }
    // 预留：workspaceId 由调用方显式传入，T2 补列后直接写入 workspace_id 列
    void workspaceId;

    try {
      if (factId) {
        const result = await tx.query(
          `INSERT INTO content_facts (id, asset_id, subject, predicate, object, context, confidence, is_current)
           VALUES ($1::uuid, $2, $3, $4, $5, $6::jsonb, $7, true)
           ON CONFLICT (id) DO NOTHING RETURNING id`,
          [factId, assetId, subject, predicate, object, JSON.stringify(context), confidence],
        );
        if ((result.rowCount ?? result.rows.length) === 0) {
          skipped += 1;
          continue;
        }
      } else {
        await tx.query(
          `INSERT INTO content_facts
             (asset_id, subject, predicate, object, context, confidence, is_current)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6, true)`,
          [assetId, subject, predicate, object, JSON.stringify(context), confidence],
        );
      }
      inserted += 1;
    } catch (e: any) {
      errors.push(`fact: ${e?.message ?? String(e)}`);
    }
  }

  return { inserted, deleted, skipped, errors };
}
