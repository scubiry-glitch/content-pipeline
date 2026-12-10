import { sourceKey } from '../storylines/aggregation.js';
import { isAssetKind } from '../storylines/signals.js';

/** 故事线分组只认项目与相关方；旧主题容器（kind='topic'）不参与泳道与主体补全。 */
export type MemberScopeKind = 'project' | 'client';

export interface MemberScopeRef {
  scopeIds: string[];
  scopeNames: string[];
  /** 与 scopeIds / scopeNames 一一对应，前端据此标注「项目 / 相关方」。 */
  scopeKinds: MemberScopeKind[];
}

export interface MemberScopeRows {
  /** v_question_ledger：id + scope_ids（会议所属 scope ∪ 问题自身 scope） */
  questions?: ReadonlyArray<{ id: unknown; scope_ids: unknown }> | null;
  /** assets：id + coalesce(metadata->'discussion'->>'scopeId', metadata->>'scopeId') */
  assets?: ReadonlyArray<{ id: unknown; scope_id: unknown }> | null;
  /** mn_scopes：id + name + kind；只有 project / client 会被收进索引 */
  scopes?: ReadonlyArray<{ id: unknown; name: unknown; kind?: unknown }> | null;
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

const isGroupKind = (v: string): v is MemberScopeKind => v === 'project' || v === 'client';
/** 项目优先于相关方：一场会议只挂一个项目，但可挂多个相关方。 */
const kindRank = (kind: MemberScopeKind) => (kind === 'project' ? 0 : 1);

/** 成员及其在候选上算好的分组（只有会议信号带 scopeIds）。 */
export interface MemberScopeInput {
  kind: string;
  id: string;
  scopeIds?: readonly string[];
}

/**
 * 成员 → 会议分组 scope 索引（key = sourceKey，即 JSON.stringify([kind, id])）。
 * - 会议问题取 scope_ids，文档/群讨论取资产上的 scopeId，会议信号取候选上的 scopeIds；都由调用方查好，这里只做纯归集。
 * - 只收 kind 为 project / client 的分组：旧主题容器（topic）、缺失或未知 kind 一律丢弃，
 *   成员因此没有分组时前端落「未标注分组」，**不回退到旧主题**。
 * - 名称缺失（scope 已删或未同步）的 id 直接丢弃，不把 uuid 露给前端。
 * - 顺序固定：项目在前、相关方在后，同类按名称、再按 id；scopeNames[0] 即主分组，
 *   前端泳道据此分组，跨分组成员不重复计数。
 */
export function memberScopeIndex(
  members: ReadonlyArray<MemberScopeInput>,
  rows: MemberScopeRows,
): Map<string, MemberScopeRef> {
  const scopes = new Map<string, { name: string; kind: MemberScopeKind }>();
  for (const row of rows.scopes ?? []) {
    const id = text(row.id);
    const name = text(row.name);
    const kind = text(row.kind);
    if (!id || !name || !isGroupKind(kind)) continue;
    scopes.set(id, { name, kind });
  }
  if (scopes.size === 0) return new Map();

  const kindsById = new Map<string, string[]>();
  for (const m of members) {
    if (!isAssetKind(m.kind)) continue;
    kindsById.set(m.id, [...(kindsById.get(m.id) ?? []), m.kind]);
  }
  const questionIds = new Set(members.filter((m) => m.kind === 'meeting_question').map((m) => m.id));

  const raw = new Map<string, Set<string>>();
  const add = (kind: string, id: string, scopeId: string) => {
    if (!scopeId || !scopes.has(scopeId)) return;
    const key = sourceKey({ kind, id });
    const set = raw.get(key) ?? new Set<string>();
    set.add(scopeId);
    raw.set(key, set);
  };

  for (const row of rows.questions ?? []) {
    const id = text(row.id);
    if (!id || !questionIds.has(id)) continue;
    const ids = Array.isArray(row.scope_ids) ? row.scope_ids : [];
    for (const scopeId of ids) add('meeting_question', id, text(scopeId));
  }
  for (const row of rows.assets ?? []) {
    const id = text(row.id);
    if (!id) continue;
    for (const kind of kindsById.get(id) ?? []) add(kind, id, text(row.scope_id));
  }
  // 会议信号：分组由候选加载时按信号自身 scope ∪ 会议 scope 算好（读时计算，不落库），这里只归集。
  for (const m of members) {
    if (m.kind !== 'meeting_signal') continue;
    for (const scopeId of m.scopeIds ?? []) add(m.kind, m.id, text(scopeId));
  }

  const index = new Map<string, MemberScopeRef>();
  for (const [key, ids] of raw) {
    const sorted = [...ids]
      .map((id) => ({ id, ...scopes.get(id)! }))
      .sort(
        (a, b) =>
          kindRank(a.kind) - kindRank(b.kind) ||
          (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
    index.set(key, {
      scopeIds: sorted.map((s) => s.id),
      scopeNames: sorted.map((s) => s.name),
      scopeKinds: sorted.map((s) => s.kind),
    });
  }
  return index;
}
