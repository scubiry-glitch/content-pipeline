// storylines/causalityRepository.ts — 因果 A 的只读接口（ADR-006 P5.1）
// 计算时读取，不落库（P5.2 的 LLM 机制解释再按 memberHash 缓存）。所有查询显式按 workspace_id 过滤。

import type { StorylineQueryClient } from './repository.js';
import { classifyDomain, inferLineCausality, type CausalEvent, type DomainCausality, type LineCausality } from './causality.js';

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

async function loadMembers(db: StorylineQueryClient, workspaceId: string, storylineIds: string[]) {
  if (storylineIds.length === 0) return new Map<string, CausalEvent[]>();
  const r = await db.query(
    `SELECT id::text AS id, storyline_id::text AS storyline_id, role, at, source_id
       FROM content_storyline_members
      WHERE workspace_id = $1::uuid AND storyline_id = ANY($2::uuid[])
      ORDER BY storyline_id, ordinal`,
    [workspaceId, storylineIds],
  );
  const out = new Map<string, CausalEvent[]>();
  for (const m of r.rows) {
    const list = out.get(m.storyline_id) ?? [];
    list.push({ id: String(m.id), role: String(m.role), at: m.at ?? null, sourceId: String(m.source_id) });
    out.set(m.storyline_id, list);
  }
  return out;
}

export async function getLineCausality(
  db: StorylineQueryClient,
  workspaceId: string,
  storylineId: string,
): Promise<(LineCausality & { storylineId: string; label: string; events: CausalEvent[] }) | undefined> {
  const r = await db.query(
    `SELECT id::text AS id, label FROM content_storylines WHERE workspace_id = $1::uuid AND id = $2::uuid`,
    [workspaceId, storylineId],
  );
  if (!r.rows[0]) return undefined;
  const events = (await loadMembers(db, workspaceId, [storylineId])).get(storylineId) ?? [];
  return { storylineId, label: String(r.rows[0].label), events, ...inferLineCausality(events) };
}

/** 一个 scope（为空时取工作区的全局线）内各故事线的链式 / 并列判定。 */
export async function getDomainCausality(
  db: StorylineQueryClient,
  workspaceId: string,
  scopeId: string | null,
  opts: { limit?: number; handoffToleranceDays?: number } = {},
): Promise<DomainCausality & { scopeId: string | null }> {
  const r = await db.query(
    `SELECT id::text AS id, label FROM content_storylines
      WHERE workspace_id = $1::uuid
        AND merged_into IS NULL
        AND COALESCE(scope_id, '${ZERO_UUID}'::uuid) = COALESCE($2::uuid, '${ZERO_UUID}'::uuid)
      ORDER BY last_active_at DESC NULLS LAST, id
      LIMIT $3`,
    [workspaceId, scopeId, Math.min(Math.max(opts.limit ?? 200, 1), 500)],
  );
  const members = await loadMembers(db, workspaceId, r.rows.map((x: any) => x.id));
  const lines = r.rows.map((x: any) => ({
    id: String(x.id),
    label: String(x.label),
    span: inferLineCausality(members.get(x.id) ?? []).span,
  }));
  return { scopeId, ...classifyDomain(lines, opts.handoffToleranceDays) };
}
