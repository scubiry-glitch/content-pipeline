// retrieval/knowledgeSearch.ts — 专家库 × 内容库跨源检索（ADR-006 P4.6）
//
// 每条结果都带来源（种类、ID、标题、所属工作区、是否共享）。租户过滤全部显式写在 SQL 里（规则 9），
// 不依赖 RLS：
//   - 文档 / 会议：assets.workspace_id = 当前工作区；
//   - 事实：content_facts 本身没有 workspace_id（隔离线 T2），经 asset_id 关联 assets 过滤；
//   - 专家知识：expert_knowledge_sources 没有 workspace_id（隔离线 T3），经 expert_profiles 过滤，
//     可见范围与其 RLS 策略一致：本工作区，或 is_shared 工作区（_shared_workspace_ids）。
// 关键词匹配（ILIKE ALL），不调用 LLM / embedding，结果顺序确定。

import type { DatabaseAdapter } from '../types.js';

export type KnowledgeSourceKind = 'document' | 'meeting' | 'fact' | 'expert_knowledge';
export const KNOWLEDGE_SOURCE_KINDS: KnowledgeSourceKind[] = ['document', 'meeting', 'fact', 'expert_knowledge'];

export interface KnowledgeSearchHit {
  source: {
    kind: KnowledgeSourceKind;
    id: string;
    title: string | null;
    /** 结果所属工作区；共享专家为其所属的共享工作区 */
    workspaceId: string;
    shared: boolean;
    assetId?: string;
    expertId?: string;
  };
  snippet: string;
  score: number;
}

export interface KnowledgeSearchOptions {
  query: string;
  limit?: number;
  sources?: KnowledgeSourceKind[];
}

export function queryTerms(query: string): string[] {
  return [...new Set(String(query ?? '').normalize('NFKC').trim().split(/\s+/).filter(Boolean))].slice(0, 5);
}

export function likePatterns(terms: string[]): string[] {
  return terms.map((t) => `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
}

const KIND_ORDER: Record<KnowledgeSourceKind, number> = { meeting: 0, document: 1, fact: 2, expert_knowledge: 3 };

export function rankHits(hits: KnowledgeSearchHit[], limit: number): KnowledgeSearchHit[] {
  return [...hits]
    .sort((a, b) => b.score - a.score
      || KIND_ORDER[a.source.kind] - KIND_ORDER[b.source.kind]
      || (a.source.id < b.source.id ? -1 : a.source.id > b.source.id ? 1 : 0))
    .slice(0, limit);
}

export async function searchKnowledge(
  db: DatabaseAdapter,
  workspaceId: string,
  options: KnowledgeSearchOptions,
): Promise<{ query: string; terms: string[]; hits: KnowledgeSearchHit[] }> {
  if (!workspaceId) throw new Error('searchKnowledge: workspaceId is required');
  const terms = queryTerms(options.query);
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
  if (terms.length === 0) return { query: options.query, terms, hits: [] };
  const patterns = likePatterns(terms);
  const want = new Set(options.sources?.length ? options.sources : KNOWLEDGE_SOURCE_KINDS);
  const first = terms[0];
  const hits: KnowledgeSearchHit[] = [];

  if (want.has('document') || want.has('meeting')) {
    const r = await db.query(
      `SELECT a.id, a.title, a.workspace_id::text AS workspace_id,
              EXISTS (SELECT 1 FROM v_mn_meeting v WHERE v.id::text = a.id) AS is_meeting,
              substr(COALESCE(a.content, ''), GREATEST(1, strpos(lower(COALESCE(a.content, '')), lower($3)) - 60), 200) AS snippet,
              (CASE WHEN COALESCE(a.title, '') ILIKE ALL($2::text[]) THEN 2 ELSE 0 END
               + CASE WHEN COALESCE(a.content, '') ILIKE ALL($2::text[]) THEN 1 ELSE 0 END) AS score
         FROM assets a
        WHERE a.workspace_id = $1::uuid
          AND a.is_deleted IS NOT TRUE
          AND (COALESCE(a.title, '') ILIKE ALL($2::text[]) OR COALESCE(a.content, '') ILIKE ALL($2::text[]))
        ORDER BY score DESC, a.id
        LIMIT $4`,
      [workspaceId, patterns, first, limit],
    );
    for (const row of r.rows) {
      const kind: KnowledgeSourceKind = row.is_meeting ? 'meeting' : 'document';
      if (!want.has(kind)) continue;
      hits.push({
        source: { kind, id: String(row.id), title: row.title ?? null, workspaceId: row.workspace_id, shared: false, assetId: String(row.id) },
        snippet: String(row.snippet ?? ''),
        score: Number(row.score) || 0,
      });
    }
  }

  if (want.has('fact')) {
    const r = await db.query(
      `SELECT f.id::text AS id, f.asset_id, a.title, a.workspace_id::text AS workspace_id,
              concat_ws(' · ', f.subject, f.predicate, f.object) AS snippet, f.confidence
         FROM content_facts f
         JOIN assets a ON a.id = f.asset_id
        WHERE a.workspace_id = $1::uuid
          AND a.is_deleted IS NOT TRUE
          AND f.is_current IS NOT FALSE
          AND concat_ws(' ', f.subject, f.predicate, f.object) ILIKE ALL($2::text[])
        ORDER BY f.confidence DESC NULLS LAST, f.id
        LIMIT $3`,
      [workspaceId, patterns, limit],
    );
    for (const row of r.rows) {
      hits.push({
        source: { kind: 'fact', id: row.id, title: row.title ?? null, workspaceId: row.workspace_id, shared: false, assetId: String(row.asset_id) },
        snippet: String(row.snippet ?? ''),
        score: 1 + Math.min(1, Math.max(0, Number(row.confidence) || 0)) * 0.5,
      });
    }
  }

  if (want.has('expert_knowledge')) {
    const r = await db.query(
      `SELECT k.id::text AS id, k.expert_id, COALESCE(k.title, k.summary) AS title,
              p.workspace_id::text AS workspace_id, p.workspace_id <> $1::uuid AS shared,
              substr(concat_ws(' ', k.summary, k.parsed_content), 1, 200) AS snippet
         FROM expert_knowledge_sources k
         JOIN expert_profiles p ON p.expert_id = k.expert_id
        WHERE k.is_active IS NOT FALSE
          AND (p.workspace_id = $1::uuid OR p.workspace_id IN (SELECT id FROM _shared_workspace_ids))
          AND concat_ws(' ', k.title, k.summary, k.parsed_content) ILIKE ALL($2::text[])
        ORDER BY k.id
        LIMIT $3`,
      [workspaceId, patterns, limit],
    );
    for (const row of r.rows) {
      hits.push({
        source: { kind: 'expert_knowledge', id: row.id, title: row.title ?? null, workspaceId: row.workspace_id,
          shared: Boolean(row.shared), expertId: String(row.expert_id) },
        snippet: String(row.snippet ?? ''),
        score: 1,
      });
    }
  }

  return { query: options.query, terms, hits: rankHits(hits, limit) };
}
