// api/src/modules/ceo/l4/incremental.ts
// CEO L4 增量跳过与依赖失效传播（ADR-006 P1.5）
//
// 1. computeMemberHash(input): 按 ID 排序输入节点与关系版本后取 SHA-256。
//    生成前比对已存储的 member_hash，未变化则跳过 LLM（0 次调用）。
// 2. dependsOnIds 失效传播: 记录每条 L4 生成项/建议依赖的节点与关系 ID；
//    收到 relation.changed 时只把 dependsOnIds 命中的项标 dirty；
//    若依赖节点/关系被撤回（retracted/rejected），标记 basisChanged=true 并展示「依据已变化」。

import { createHash } from 'node:crypto';
import type { PromptCtx } from '../prompts/index.js';
import { L3_CONTEXT_BY_AXIS } from '../prompts/l3Context.js';
import { roomOfAxis } from './dirty.js';

export interface DbLike {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
}

export interface VersionedRef {
  id: string;
  version?: string | number | null;
  status?: string | null;
}

export interface MemberHashInput {
  nodes: VersionedRef[];
  relations?: VersionedRef[];
}

export interface L4Fingerprint {
  memberHash: string;
  dependsOnIds: string[];
}

export interface L4SuggestionRecord {
  id: string;
  axis: string;
  title?: string;
  dependsOnIds: string[];
  memberHash?: string | null;
  dirty?: boolean;
  basisChanged?: boolean;
  basisChangedIds?: string[];
  basisNotice?: string | null;
}

export const BASIS_CHANGED_NOTICE = '依据已变化';
const ZERO = '00000000-0000-0000-0000-000000000000';

/**
 * 确定性计算 memberHash：对输入节点与关系按 id 字典序排序后做 SHA-256。
 * 与输入数组顺序无关，任何节点/关系增删或版本变化都会改变哈希。
 */
export function computeMemberHash(input: MemberHashInput): string {
  const normNodes = [...(input.nodes ?? [])]
    .filter((n) => n && n.id)
    .map((n) => ({
      id: String(n.id),
      v: n.version != null ? String(n.version) : '',
      s: n.status != null ? String(n.status) : '',
    }))
    .sort((a, b) => a.id.localeCompare(b.id) || a.v.localeCompare(b.v));

  const normRels = [...(input.relations ?? [])]
    .filter((r) => r && r.id)
    .map((r) => ({
      id: String(r.id),
      v: r.version != null ? String(r.version) : '',
      s: r.status != null ? String(r.status) : '',
    }))
    .sort((a, b) => a.id.localeCompare(b.id) || a.v.localeCompare(b.v));

  const canonical = JSON.stringify({ n: normNodes, r: normRels });
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * 从 PromptCtx.l3 提取某个 axis 实际消费的节点集合，生成 memberHash 与 dependsOnIds。
 */
export function extractAxisFingerprint(ctx: PromptCtx, axis: string): L4Fingerprint {
  const sections = L3_CONTEXT_BY_AXIS[axis] ?? [];
  const l3 = ctx?.l3;
  if (!l3 || sections.length === 0) {
    return { memberHash: computeMemberHash({ nodes: [] }), dependsOnIds: [] };
  }

  const nodes: VersionedRef[] = [];
  const depSet = new Set<string>();

  const push = (id: string | undefined | null, version: string) => {
    if (!id) return;
    const s = String(id);
    nodes.push({ id: s, version });
    depSet.add(s);
  };

  if (sections.includes('decisions')) {
    for (const d of l3.decisions ?? []) {
      push(d.id, `${d.isCurrent ? '1' : '0'}:${d.needsReview ? '1' : '0'}:${d.reviewReason ?? ''}:${d.title}`);
    }
  }
  if (sections.includes('assumptions')) {
    for (const a of l3.assumptions ?? []) {
      push(a.id, `${a.state}:${a.grade ?? ''}:${a.affected}:${a.text}`);
    }
  }
  if (sections.includes('questions')) {
    for (const q of l3.questions ?? []) {
      push(q.id, `${q.status}:${q.timesRaised}:${q.text}`);
    }
  }
  if (sections.includes('risks')) {
    for (const r of l3.risks ?? []) {
      push(r.id, `${r.severity ?? ''}:${r.heat}:${r.trend ?? ''}:${r.hasAction ? '1' : '0'}`);
    }
  }
  if (sections.includes('reliability')) {
    for (const p of l3.reliability ?? []) {
      push(`person:${p.name}`, `${p.commitKeptRate ?? ''}:${p.assumptionHitRate ?? ''}:${p.sampleN}`);
    }
  }
  if (sections.includes('entities')) {
    for (const e of l3.entities ?? []) {
      push(`entity:${e.name}`, `${e.totalMentions}:${e.meetings}:${e.latestDecisionId ?? ''}`);
    }
  }

  return {
    memberHash: computeMemberHash({ nodes }),
    dependsOnIds: [...depSet].sort(),
  };
}

/** 读取上次成功生成记录的 member_hash */
export async function getStoredL4MemberHash(
  db: DbLike,
  args: { workspaceId: string | null; scopeId: string | null; axis: string },
): Promise<string | null> {
  try {
    const res = await db.query(
      `/* ceo:l4-get-member-hash */
       SELECT member_hash
         FROM ceo_l4_dirty
        WHERE COALESCE(workspace_id, '${ZERO}'::uuid) = COALESCE($1::uuid, '${ZERO}'::uuid)
          AND COALESCE(scope_id, '${ZERO}'::uuid) = COALESCE($2::uuid, '${ZERO}'::uuid)
          AND axis = $3
        LIMIT 1`,
      [args.workspaceId, args.scopeId, args.axis],
    );
    const h = res.rows?.[0]?.member_hash;
    return typeof h === 'string' && h.length > 0 ? h : null;
  } catch {
    return null;
  }
}

/** 保存本次成功生成的 member_hash 与 depends_on_ids，并清除 basis_changed */
export async function saveL4Fingerprint(
  db: DbLike,
  args: {
    workspaceId: string | null;
    scopeId: string | null;
    axis: string;
    runId: string;
    memberHash: string;
    dependsOnIds: string[];
  },
): Promise<void> {
  const room = roomOfAxis(args.axis) ?? 'panorama';
  try {
    await db.query(
      `/* ceo:l4-save-fingerprint */
       INSERT INTO ceo_l4_dirty
         (workspace_id, scope_id, axis, room, dirty_at, cleared_at, cleared_run_id,
          member_hash, depends_on_ids, basis_changed, basis_changed_ids, mark_count)
       VALUES ($1::uuid, $2::uuid, $3, $4, NOW(), NOW(), $5::uuid, $6, $7::text[], FALSE, '{}'::text[], 0)
       ON CONFLICT ((COALESCE(workspace_id, '${ZERO}'::uuid)), (COALESCE(scope_id, '${ZERO}'::uuid)), axis)
       DO UPDATE SET
         member_hash = EXCLUDED.member_hash,
         depends_on_ids = EXCLUDED.depends_on_ids,
         basis_changed = FALSE,
         basis_changed_ids = '{}'::text[],
         cleared_at = NOW(),
         cleared_run_id = EXCLUDED.cleared_run_id`,
      [args.workspaceId, args.scopeId, args.axis, room, args.runId, args.memberHash, args.dependsOnIds],
    );
  } catch {
    // 兼容尚未跑 048 迁移或单测 mock DB
  }
}

/**
 * 内存/纯函数级精准失效传播（供单测及应用层展示复用）：
 * 只把 dependsOnIds 与 changedIds 有交集的建议标 dirty；
 * 若与 retractedIds 有交集，标记 basisChanged=true 且 basisNotice='依据已变化'。
 */
export function applyDependencyInvalidation(
  suggestions: ReadonlyArray<L4SuggestionRecord>,
  event: { changedIds: ReadonlyArray<string>; retractedIds?: ReadonlyArray<string> },
): L4SuggestionRecord[] {
  const changed = new Set(event.changedIds ?? []);
  const retracted = new Set(event.retractedIds ?? []);

  return suggestions.map((s) => {
    const deps = s.dependsOnIds ?? [];
    const hitChanged = deps.filter((id) => changed.has(id) || retracted.has(id));
    const hitRetracted = deps.filter((id) => retracted.has(id));

    if (hitChanged.length === 0) {
      return { ...s };
    }

    const basisChanged = Boolean(s.basisChanged) || hitRetracted.length > 0;
    const basisChangedIds = Array.from(new Set([...(s.basisChangedIds ?? []), ...hitRetracted]));
    return {
      ...s,
      dirty: true,
      basisChanged,
      basisChangedIds,
      basisNotice: basisChanged ? BASIS_CHANGED_NOTICE : s.basisNotice ?? null,
    };
  });
}

/**
 * 数据库级 depends_on_ids 失效传播：
 * 收到 relation.changed 时，按 changedIds 精准将依赖这些 ID 的 ceo_l4_dirty 行标 dirty；
 * 若 retractedIds 命中，同步置 basis_changed = TRUE。
 */
export async function markDependentCeoL4Dirty(
  db: DbLike,
  args: {
    workspaceId: string | null;
    changedIds: string[];
    retractedIds?: string[];
    cause: string;
  },
): Promise<{ affectedAxes: string[]; basisChangedAxes: string[] }> {
  const allChanged = Array.from(new Set([...(args.changedIds ?? []), ...(args.retractedIds ?? [])].filter(Boolean)));
  const retracted = Array.from(new Set((args.retractedIds ?? []).filter(Boolean)));
  if (allChanged.length === 0) return { affectedAxes: [], basisChangedAxes: [] };

  try {
    const res = await db.query(
      `/* ceo:l4-mark-dependent-dirty */
       UPDATE ceo_l4_dirty
          SET dirty_at = NOW(),
              reason = $3,
              mark_count = mark_count + 1,
              basis_changed = CASE
                WHEN cardinality($4::text[]) > 0 AND depends_on_ids && $4::text[] THEN TRUE
                ELSE basis_changed
              END,
              basis_changed_ids = CASE
                WHEN cardinality($4::text[]) > 0 AND depends_on_ids && $4::text[]
                  THEN ARRAY(SELECT DISTINCT unnest(array_cat(basis_changed_ids, $4::text[])))
                ELSE basis_changed_ids
              END
        WHERE ($1::uuid IS NULL OR workspace_id = $1::uuid)
          AND depends_on_ids && $2::text[]
       RETURNING axis, basis_changed`,
      [args.workspaceId, allChanged, `depends_on:${args.cause}`, retracted],
    );
    const rows = (res.rows ?? []) as Array<{ axis: string; basis_changed: boolean }>;
    return {
      affectedAxes: rows.map((r) => r.axis),
      basisChangedAxes: rows.filter((r) => r.basis_changed).map((r) => r.axis),
    };
  } catch {
    return { affectedAxes: [], basisChangedAxes: [] };
  }
}

/**
 * 高阶执行器：封装 L4 生成前的 memberHash 检查，未变化直接跳过 LLM（0 次调用）。
 */
export async function executeL4WithMemberHash<T>(args: {
  db: DbLike;
  workspaceId: string | null;
  scopeId: string | null;
  axis: string;
  runId: string;
  fingerprint: L4Fingerprint;
  force?: boolean;
  runLlm: () => Promise<T>;
}): Promise<
  | { skipped: true; memberHash: string; dependsOnIds: string[] }
  | { skipped: false; memberHash: string; dependsOnIds: string[]; output: T }
> {
  if (!args.force && args.fingerprint.dependsOnIds.length > 0) {
    const prevHash = await getStoredL4MemberHash(args.db, {
      workspaceId: args.workspaceId,
      scopeId: args.scopeId,
      axis: args.axis,
    });
    if (prevHash && prevHash === args.fingerprint.memberHash) {
      return {
        skipped: true,
        memberHash: args.fingerprint.memberHash,
        dependsOnIds: args.fingerprint.dependsOnIds,
      };
    }
  }

  const output = await args.runLlm();
  await saveL4Fingerprint(args.db, {
    workspaceId: args.workspaceId,
    scopeId: args.scopeId,
    axis: args.axis,
    runId: args.runId,
    memberHash: args.fingerprint.memberHash,
    dependsOnIds: args.fingerprint.dependsOnIds,
  });
  return {
    skipped: false,
    memberHash: args.fingerprint.memberHash,
    dependsOnIds: args.fingerprint.dependsOnIds,
    output,
  };
}
