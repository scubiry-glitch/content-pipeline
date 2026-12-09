import { sourceKey } from '../storylines/aggregation.js';

export interface MemberScopeRef {
  scopeIds: string[];
  scopeNames: string[];
}

export interface MemberScopeRows {
  /** v_question_ledger：id + scope_ids（会议所属 scope ∪ 问题自身 scope） */
  questions?: ReadonlyArray<{ id: unknown; scope_ids: unknown }> | null;
  /** assets：id + coalesce(metadata->'discussion'->>'scopeId', metadata->>'scopeId') */
  assets?: ReadonlyArray<{ id: unknown; scope_id: unknown }> | null;
  /** mn_scopes：id + name */
  scopes?: ReadonlyArray<{ id: unknown; name: unknown }> | null;
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/**
 * 成员 → 会议主题 scope 索引（key = sourceKey，即 JSON.stringify([kind, id])）。
 * - 会议问题取 scope_ids，文档/群讨论取资产上的 scopeId；两类都由调用方查好，这里只做纯归集。
 * - 主题名缺失（scope 已删或未同步）的 id 直接丢弃，不把 uuid 露给前端。
 * - 顺序按主题名固定：scopeNames[0] 即主主题，前端泳道据此分组，跨主题成员不重复计数。
 */
export function memberScopeIndex(
  members: ReadonlyArray<{ kind: string; id: string }>,
  rows: MemberScopeRows,
): Map<string, MemberScopeRef> {
  const names = new Map<string, string>();
  for (const row of rows.scopes ?? []) {
    const id = text(row.id);
    const name = text(row.name);
    if (id && name) names.set(id, name);
  }
  if (names.size === 0) return new Map();

  const kindsById = new Map<string, string[]>();
  for (const m of members) {
    if (m.kind === 'meeting_question') continue;
    kindsById.set(m.id, [...(kindsById.get(m.id) ?? []), m.kind]);
  }
  const questionIds = new Set(members.filter((m) => m.kind === 'meeting_question').map((m) => m.id));

  const raw = new Map<string, Set<string>>();
  const add = (kind: string, id: string, scopeId: string) => {
    if (!scopeId || !names.has(scopeId)) return;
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

  const index = new Map<string, MemberScopeRef>();
  for (const [key, ids] of raw) {
    const sorted = [...ids]
      .map((id) => ({ id, name: names.get(id)! }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    index.set(key, { scopeIds: sorted.map((s) => s.id), scopeNames: sorted.map((s) => s.name) });
  }
  return index;
}
