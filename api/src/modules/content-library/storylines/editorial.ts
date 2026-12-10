import { sourceKey, type AggregateLine, type ReviewRef } from './aggregation.js';
import type { StorylineQueryClient } from './repository.js';
import type { RoutingCandidate } from './ruleRouting.js';
export interface MemberDecision {
  key: string;
  kind: RoutingCandidate['kind'];
  id: string;
  included: boolean;
}
export async function editorialReady(db: StorylineQueryClient): Promise<boolean> {
  return (
    await db.query(
      "SELECT to_regclass('content_storyline_confirmed_goals') IS NOT NULL AND to_regclass('content_storyline_member_decisions') IS NOT NULL AS ready",
    )
  ).rows[0].ready;
}
export async function readDecisions(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
): Promise<MemberDecision[]> {
  if (!(await editorialReady(db))) return [];
  return (
    await db.query(
      `SELECT line_key AS key,source_kind AS kind,source_id AS id,included FROM content_storyline_member_decisions
    WHERE workspace_id=$1 AND scope_id IS NOT DISTINCT FROM $2::uuid ORDER BY line_key,source_kind,source_id`,
      [ws, scope],
    )
  ).rows as MemberDecision[];
}

// Apply after splitting/deduplication. The original inputs used by the story writer remain untouched.
export function applyDecisions(
  lines: AggregateLine[],
  review: ReviewRef[],
  decisions: MemberDecision[],
  visible: Map<string, RoutingCandidate>,
) {
  if (!decisions.length) return { lines, review };
  const byLine = new Map<string, MemberDecision[]>();
  for (const d of decisions) {
    const items = byLine.get(d.key) ?? [];
    items.push(d);
    byLine.set(d.key, items);
  }
  const removed: ReviewRef[] = [];
  const added = new Set<string>();
  const adjusted = lines.map((l) => {
    const edits = byLine.get(l.key);
    if (!edits) return l;
    const members = new Map(l.members.map((m) => [sourceKey(m.node), m]));
    for (const e of edits) {
      const key = sourceKey(e),
        node = visible.get(key);
      if (!node) continue;
      if (e.included) {
        added.add(key);
        if (!members.has(key)) members.set(key, { node, origins: [] });
      } else {
        const old = members.get(key);
        if (old)
          removed.push({
            kind: node.kind,
            id: node.id,
            origins: old.origins,
            memberIds: old.memberIds,
            reason: 'protected',
          });
        members.delete(key);
      }
    }
    return { ...l, members: [...members.values()] };
  });
  // 人工把一条线的成员全部移出（如把重复线并入另一条）后，这条线不再显示；
  // 原本就没有成员的线（如预留路由）不受影响。
  const kept = adjusted.filter((l, i) => l.members.length > 0 || lines[i].members.length === 0);
  const assigned = new Set(adjusted.flatMap((l) => l.members.map((m) => sourceKey(m.node))));
  // An unrelated review can carry provenance even when that source also appears on another line.
  const pending = review.filter(
    (r) => !added.has(sourceKey(r)) || r.origins.length > 0 || !!r.memberIds?.length,
  );
  const unassigned = new Map<string, ReviewRef>();
  for (const r of removed) {
    const key = sourceKey(r);
    if (assigned.has(key)) continue;
    const prev = unassigned.get(key);
    unassigned.set(key, {
      ...r,
      origins: [...new Set([...(prev?.origins ?? []), ...r.origins])],
      memberIds: [...new Set([...(prev?.memberIds ?? []), ...(r.memberIds ?? [])])],
    });
  }
  return { lines: kept, review: [...pending, ...unassigned.values()] };
}

export async function readConfirmedGoal(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  key: string,
) {
  return (
    await db.query(
      `SELECT goal AS text,revision,confirmed_at AS "confirmedAt" FROM content_storyline_confirmed_goals
    WHERE workspace_id=$1 AND scope_id IS NOT DISTINCT FROM $2::uuid AND line_key=$3`,
      [ws, scope, key],
    )
  ).rows[0] as { text: string; revision: number; confirmedAt: Date } | undefined;
}
