// api/src/modules/meeting-notes/l3/personProfileDocuments.ts
// 专家/人物画像的文档原料加载与可选原料清单查询（会议纪要清单 + 专家知识材料 + 工作区知识库文档）。

import type { DatabaseAdapter } from '../types.js';

export interface ProfileDocumentItem {
  id: string;
  origin: 'expert_knowledge' | 'asset';
  sourceType: string;
  title: string;
  summary: string | null;
  keyInsights: string[];
  excerpt: string;
  assetId: string | null;
}

export interface ProfileSourceOptionMeeting {
  id: string;
  title: string;
  date: string | null;
  hasAnalysis: boolean;
}

export interface ProfileSourceOptionKnowledge {
  id: string;
  sourceType: string;
  title: string;
  summary: string | null;
  assetId: string | null;
  createdAt: string | null;
}

export interface ProfileSourceOptionAsset {
  id: string;
  title: string;
  type: string;
  createdAt: string | null;
}

const PER_DOC_EXCERPT_CAP = 1800;
const TOTAL_DOC_CHAR_BUDGET = 8000;

function trimCompact(s: unknown, max: number): string {
  const cleaned = String(s ?? '').replace(/\s+/g, ' ').trim();
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
}

function parseInsights(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
    } catch { /* ignore */ }
  }
  return [];
}

/** 根据 expert_id 找关联的 mn_people（先查 metadata.expert_export.expert_id，再按同工作区姓名兜底） */
export async function findLinkedPersonForExpert(
  db: DatabaseAdapter,
  expertId: string,
  expertName: string,
  workspaceId: string | null,
): Promise<{
  id: string;
  canonical_name: string;
  aliases: unknown;
  role: string | null;
  org: string | null;
  metadata: Record<string, unknown> | null;
} | null> {
  const byExport = await db.query(
    `SELECT id::text AS id, canonical_name, aliases, role, org, metadata
       FROM mn_people
      WHERE metadata->'expert_export'->>'expert_id' = $1
        AND ($2::uuid IS NULL OR workspace_id = $2::uuid)
      ORDER BY updated_at DESC NULLS LAST
      LIMIT 1`,
    [expertId, workspaceId],
  ).catch(() => ({ rows: [] }));
  if (byExport.rows[0]) return byExport.rows[0] as never;

  const cleanName = expertName.trim();
  if (!cleanName) return null;
  const byName = await db.query(
    `SELECT id::text AS id, canonical_name, aliases, role, org, metadata
       FROM mn_people
      WHERE canonical_name = $1
        AND ($2::uuid IS NULL OR workspace_id = $2::uuid)
      ORDER BY updated_at DESC NULLS LAST
      LIMIT 1`,
    [cleanName, workspaceId],
  ).catch(() => ({ rows: [] }));
  return (byName.rows[0] as never) ?? null;
}

/** 查询人物关联的近 20 场会议（供画像抽屉与专家管理页展示“会议纪要清单”） */
export async function listPersonCandidateMeetings(
  db: DatabaseAdapter,
  personId: string,
  limit = 20,
): Promise<ProfileSourceOptionMeeting[]> {
  const res = await db.query(
    `SELECT DISTINCT m.id::text AS id,
            COALESCE(NULLIF(trim(m.title), ''), NULLIF(trim(m.metadata->>'title'), ''), '未命名会议') AS title,
            COALESCE(m.metadata->>'occurred_at', m.metadata->'analysis'->>'date', left(m.created_at::text, 10)) AS date,
            COALESCE(m.metadata->>'occurred_at', m.metadata->'analysis'->>'date', m.created_at::text) AS sort_key,
            (m.metadata ? 'analysis') AS has_analysis
       FROM (
         SELECT meeting_id::text AS meeting_id FROM mn_speech_quality           WHERE person_id = $1
         UNION
         SELECT meeting_id::text AS meeting_id FROM mn_commitments              WHERE person_id = $1 AND COALESCE(node_status, 'active') = 'active'
         UNION
         SELECT meeting_id::text AS meeting_id FROM mn_role_trajectory_points   WHERE person_id = $1
         UNION
         SELECT meeting_id::text AS meeting_id FROM mn_silence_signals          WHERE person_id = $1
         UNION
         SELECT meeting_id::text AS meeting_id FROM mn_meeting_participants     WHERE confirmed_person_id = $1
         UNION
         SELECT meeting_id::text AS meeting_id FROM mn_decisions                WHERE proposer_person_id = $1 AND COALESCE(node_status, 'active') = 'active'
         UNION
         SELECT abstracted_from_meeting_id::text AS meeting_id FROM mn_judgments WHERE author_person_id = $1 AND abstracted_from_meeting_id IS NOT NULL AND COALESCE(node_status, 'active') = 'active'
         UNION
         SELECT first_raised_meeting_id::text AS meeting_id FROM mn_open_questions WHERE owner_person_id = $1 AND first_raised_meeting_id IS NOT NULL AND COALESCE(node_status, 'active') = 'active'
         UNION
         SELECT last_raised_meeting_id::text AS meeting_id FROM mn_open_questions  WHERE owner_person_id = $1 AND last_raised_meeting_id IS NOT NULL AND COALESCE(node_status, 'active') = 'active'
         UNION
         SELECT meeting_id::text AS meeting_id FROM mn_assumptions              WHERE verifier_person_id = $1 AND COALESCE(node_status, 'active') = 'active'
         UNION
         SELECT meeting_id::text AS meeting_id FROM mn_cognitive_biases         WHERE by_person_id = $1
         UNION
         SELECT meeting_id::text AS meeting_id FROM mn_counterfactuals          WHERE rejected_by_person_id = $1 AND COALESCE(node_status, 'active') = 'active'
         UNION
         SELECT meeting_id::text AS meeting_id FROM mn_mental_model_invocations WHERE invoked_by_person_id = $1
         UNION
         SELECT meeting_id::text AS meeting_id FROM mn_focus_map                WHERE person_id = $1
         UNION
         SELECT first_seen_meeting_id::text AS meeting_id FROM mn_people        WHERE id = $1 AND first_seen_meeting_id IS NOT NULL
         UNION
         SELECT a2.id::text AS meeting_id FROM assets a2
          WHERE a2.metadata ? 'participantOverrides'
            AND EXISTS (SELECT 1 FROM jsonb_each_text(a2.metadata->'participantOverrides') e WHERE e.value = $1::text)
       ) mids
       JOIN assets m ON m.id::text = mids.meeting_id
      ORDER BY sort_key DESC
      LIMIT $2`,
    [personId, limit],
  ).catch(() => ({ rows: [] }));

  return (res.rows ?? []).map((r: Record<string, unknown>) => ({
    id: String(r.id),
    title: String(r.title ?? '未命名会议'),
    date: r.date ? String(r.date).slice(0, 10) : null,
    hasAnalysis: Boolean(r.has_analysis),
  }));
}

/** 列出当前工作区可用于补充专家画像的知识库文档（排除纯会议转写，支持关键词搜索） */
export async function listWorkspaceCandidateAssets(
  db: DatabaseAdapter,
  workspaceId: string | null,
  q?: string | null,
  limit = 25,
): Promise<ProfileSourceOptionAsset[]> {
  const params: unknown[] = [];
  const clauses: string[] = [
    `COALESCE(is_deleted, false) = false`,
    `COALESCE(is_hidden, false) = false`,
    `COALESCE(type, 'file') NOT IN ('transcript', 'meeting_minutes')`,
    `NOT (COALESCE(metadata, '{}'::jsonb) ? 'meeting_kind')`,
    `length(COALESCE(content, '')) >= 40`,
  ];
  if (workspaceId) {
    params.push(workspaceId);
    clauses.push(`(workspace_id = $${params.length}::uuid OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))`);
  }
  if (q && q.trim()) {
    params.push(`%${q.trim()}%`);
    clauses.push(`(title ILIKE $${params.length} OR source ILIKE $${params.length})`);
  }
  params.push(limit);

  const res = await db.query(
    `SELECT id::text AS id, COALESCE(NULLIF(trim(title), ''), '未命名文档') AS title,
            COALESCE(type, 'file') AS type, created_at
       FROM assets
      WHERE ${clauses.join(' AND ')}
      ORDER BY created_at DESC NULLS LAST
      LIMIT $${params.length}`,
    params,
  ).catch(() => ({ rows: [] }));

  return (res.rows ?? []).map((r: Record<string, unknown>) => ({
    id: String(r.id),
    title: String(r.title ?? '未命名文档'),
    type: String(r.type ?? 'file'),
    createdAt: r.created_at ? String(r.created_at) : null,
  }));
}

/** 读取专家的知识材料清单（含关联的知识库 asset_id） */
export async function listExpertCandidateKnowledge(
  db: DatabaseAdapter,
  expertId: string,
): Promise<ProfileSourceOptionKnowledge[]> {
  const res = await db.query(
    `SELECT id::text AS id, source_type, title, summary, metadata->>'asset_id' AS asset_id, created_at
       FROM expert_knowledge_sources
      WHERE expert_id = $1 AND is_active = true
      ORDER BY created_at DESC`,
    [expertId],
  ).catch(() => ({ rows: [] }));

  return (res.rows ?? []).map((r: Record<string, unknown>) => ({
    id: String(r.id),
    sourceType: String(r.source_type ?? 'publication'),
    title: String(r.title ?? '未命名材料'),
    summary: r.summary ? String(r.summary) : null,
    assetId: r.asset_id ? String(r.asset_id) : null,
    createdAt: r.created_at ? String(r.created_at) : null,
  }));
}

/** 载入本次送入抽取引擎的文档原料：专家知识材料（expert_knowledge_sources）+ 选中的知识库文档（assets） */
export async function loadProfileDocuments(
  db: DatabaseAdapter,
  opts: {
    expertId?: string | null;
    knowledgeSourceIds?: string[];
    assetIds?: string[];
    workspaceId?: string | null;
  },
): Promise<ProfileDocumentItem[]> {
  const docs: ProfileDocumentItem[] = [];
  const seenAssetIds = new Set<string>();
  let remainingBudget = TOTAL_DOC_CHAR_BUDGET;

  // 1) 专家知识材料（若传了 knowledgeSourceIds 则按勾选过滤；若未传但有 expertId 则默认全部启用材料）
  const hasExplicitKs = Array.isArray(opts.knowledgeSourceIds);
  if ((hasExplicitKs && opts.knowledgeSourceIds!.length > 0) || (!hasExplicitKs && opts.expertId)) {
    const ksRes = hasExplicitKs
      ? await db.query(
          `SELECT id::text AS id, source_type, title, summary, key_insights, parsed_content,
                  metadata->>'asset_id' AS asset_id
             FROM expert_knowledge_sources
            WHERE is_active = true AND id::text = ANY($1::text[])
            ORDER BY created_at DESC LIMIT 12`,
          [opts.knowledgeSourceIds],
        ).catch(() => ({ rows: [] }))
      : await db.query(
          `SELECT id::text AS id, source_type, title, summary, key_insights, parsed_content,
                  metadata->>'asset_id' AS asset_id
             FROM expert_knowledge_sources
            WHERE expert_id = $1 AND is_active = true
            ORDER BY created_at DESC LIMIT 12`,
          [opts.expertId],
        ).catch(() => ({ rows: [] }));

    for (const r of ksRes.rows ?? []) {
      const cap = Math.min(PER_DOC_EXCERPT_CAP, Math.max(400, remainingBudget));
      const excerpt = trimCompact(r.parsed_content, cap);
      remainingBudget = Math.max(0, remainingBudget - excerpt.length);
      const assetId = r.asset_id ? String(r.asset_id) : null;
      if (assetId) seenAssetIds.add(assetId);
      docs.push({
        id: String(r.id),
        origin: 'expert_knowledge',
        sourceType: String(r.source_type ?? 'publication'),
        title: String(r.title ?? '未命名材料'),
        summary: r.summary ? trimCompact(r.summary, 300) : null,
        keyInsights: parseInsights(r.key_insights).slice(0, 6),
        excerpt,
        assetId,
      });
    }
  }

  // 2) 额外选中的知识库文档（assets）
  const extraAssetIds = (opts.assetIds ?? []).filter((aid) => aid && !seenAssetIds.has(aid));
  if (extraAssetIds.length > 0) {
    const params: unknown[] = [extraAssetIds];
    const wsFilter = opts.workspaceId
      ? `AND (workspace_id = $2::uuid OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))`
      : '';
    if (opts.workspaceId) params.push(opts.workspaceId);

    const aRes = await db.query(
      `SELECT id::text AS id, COALESCE(NULLIF(trim(title), ''), '未命名文档') AS title,
              COALESCE(type, 'file') AS type, content
         FROM assets
        WHERE id::text = ANY($1::text[])
          AND COALESCE(is_deleted, false) = false
          ${wsFilter}
        ORDER BY created_at DESC LIMIT 10`,
      params,
    ).catch(() => ({ rows: [] }));

    for (const r of aRes.rows ?? []) {
      const cap = Math.min(PER_DOC_EXCERPT_CAP, Math.max(400, remainingBudget));
      const excerpt = trimCompact(r.content, cap);
      if (!excerpt) continue;
      remainingBudget = Math.max(0, remainingBudget - excerpt.length);
      docs.push({
        id: String(r.id),
        origin: 'asset',
        sourceType: String(r.type ?? 'file'),
        title: String(r.title ?? '未命名文档'),
        summary: null,
        keyInsights: [],
        excerpt,
        assetId: String(r.id),
      });
    }
  }

  return docs;
}

/** 将文档原料格式化为 prompt 章节 */
export function formatDocumentsPromptSection(docs: ProfileDocumentItem[]): string[] {
  if (docs.length === 0) return [];
  const lines: string[] = [];
  lines.push(`## 知识文档与专家材料（共 ${docs.length} 篇）`);
  for (const d of docs) {
    const tag = d.origin === 'expert_knowledge' ? `专家材料/${d.sourceType}` : `知识库文档/${d.sourceType}`;
    lines.push(`### 「${d.title}」(${tag})`);
    if (d.summary) lines.push(`- 摘要：${d.summary}`);
    if (d.keyInsights.length > 0) lines.push(`- 关键洞察：${d.keyInsights.join('；')}`);
    if (d.excerpt) lines.push(`- 正文摘录：${d.excerpt}`);
    lines.push('');
  }
  return lines;
}
