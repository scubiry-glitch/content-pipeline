import { createHash } from 'node:crypto';
import type { Client } from 'pg';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import {
  boundaryModel,
  type Boundary,
  type Review,
} from '../../src/modules/meeting-notes/scope/projectBoundaries.js';
type Reference = { meetingId: string; kind: string; scopeId: string };
type Link = { meeting: string; scope: string };
type Score = { covered: number };

export function foldFor(family: string, round = 1) {
  return (
    createHash('sha256')
      .update('ADR008-boundary-v' + round + ':' + family)
      .digest()
      .readUInt32BE(0) % 5
  );
}

// Align by meeting, never position. The same project and at least one
// current Stage action must survive every change in the other families.
export function stableBoundaries(splits: Boundary[][]) {
  if (splits.length !== 3) throw Error('three splits required');
  const peers = splits.slice(1).map((group) => new Map(group.map((t) => [t.meeting, t])));
  return splits[0].map((row) => {
    const matches = peers.map((p) => p.get(row.meeting));
    const evidence = row.evidence.filter((e) =>
      matches.every((x) => x?.evidence.some((t) => t.current === e.current)),
    );
    const agreed = (k: 'ranked' | 'nearest' | 'agreed' | 'accepted') =>
      matches.every((x) => x?.[k] === row[k]) ? row[k] : undefined;
    return {
      ...row,
      evidence,
      ranked: agreed('ranked'),
      nearest: agreed('nearest'),
      agreed: agreed('agreed'),
      accepted: evidence.length ? agreed('accepted') : undefined,
      available: row.available.filter((id) => matches.every((x) => x?.available.includes(id))),
      repeated: row.repeated.filter((id) => matches.every((x) => x?.repeated.includes(id))),
    };
  });
}

export async function readBoundaryReviews(db: SuggestDb, ws: string, ids: string[]) {
  if (!ws || !ids.length) return [];
  // Only a still-current approval can teach an identity. The later timestamp
  // prevents backdating a restored membership to an old suggestion decision.
  const result = await db.query(
    `
 WITH feedback AS (
 SELECT h.meeting_id,h.scope_id,h.state='accepted' AS accepted,
   CASE WHEN h.state='accepted' THEN greatest(h.decided_at,m.bound_at) ELSE h.decided_at END AS at
 FROM mn_scope_suggestions h JOIN mn_scopes s ON s.workspace_id=$1 AND s.id=h.scope_id AND s.kind='project' AND s.status='active'
 LEFT JOIN mn_scope_members m ON m.workspace_id=$1 AND m.meeting_id=h.meeting_id AND m.scope_id=h.scope_id
 WHERE h.workspace_id=$1 AND h.meeting_id::text=ANY($2::text[]) AND h.decided_at IS NOT NULL AND h.scope_kind='project'
 AND (h.state='rejected' OR (h.state='accepted' AND m.bound_at IS NOT NULL AND m.reason IS DISTINCT FROM 'adr008:classification:v1'))
 UNION ALL
 SELECT m.meeting_id,m.scope_id,true,m.bound_at
 FROM mn_scope_members m JOIN mn_scopes s ON s.workspace_id=$1 AND s.id=m.scope_id AND s.kind='project' AND s.status='active'
 WHERE m.workspace_id=$1 AND m.meeting_id::text=ANY($2::text[])
 AND (m.reason IN ('人工确认新分组候选','bound-at-upload','suggestion-accepted') OR m.reason LIKE 'suggestion-replaced:%')
 AND NOT EXISTS(SELECT 1 FROM mn_scope_suggestions h WHERE h.workspace_id=$1 AND h.scope_id=m.scope_id AND h.meeting_id=m.meeting_id AND h.state='accepted'))
 SELECT $1::text AS workspace,meeting_id::text AS meeting,scope_id::text AS scope,accepted,
 to_char(at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at FROM feedback WHERE at IS NOT NULL`,
    [ws, ids],
  );
  return result.rows as Review[];
}

export function boundaryReport<T extends Score>(
  rows: Boundary[],
  sample: string[],
  refs: Reference[],
  deny: ReadonlySet<string>,
  score: (ids: string[], choices: Link[]) => T,
) {
  const labels = new Map<string, Set<string>>();
  for (const r of refs) {
    if (r.kind !== 'project' || deny.has(r.meetingId + ':' + r.scopeId)) continue;
    const group = labels.get(r.meetingId) ?? new Set<string>();
    group.add(r.scopeId);
    labels.set(r.meetingId, group);
  }
  const visible = new Set(sample);
  const valid = rows.filter((r) => visible.has(r.meeting));
  const actual = (id: string) => {
    const g = labels.get(id);
    return g?.size === 1 ? [...g][0] : undefined;
  };
  const open = new Set(sample.filter((id) => !score([id], []).covered));
  const measure = (mode: 'ranked' | 'nearest' | 'agreed' | 'accepted') => {
    const totals = {
      hit: 0,
      conflict: 0,
      unknown: 0,
      ambiguous: 0,
      unnamedHit: 0,
      unnamedConflict: 0,
      addedHit: 0,
      addedConflict: 0,
      addedUnknown: 0,
    };
    for (const r of valid) {
      const p = r[mode];
      if (!p || deny.has(r.meeting + ':' + p)) continue;
      const a = actual(r.meeting);
      if (!a && labels.has(r.meeting)) {
        totals.ambiguous++;
        continue;
      }
      totals[!a ? 'unknown' : a === p ? 'hit' : 'conflict']++;
      if (a && !r.named.includes(a)) totals[a === p ? 'unnamedHit' : 'unnamedConflict']++;
      if (open.has(r.meeting)) totals[!a ? 'addedUnknown' : a === p ? 'addedHit' : 'addedConflict']++;
    }
    return totals;
  };
  const extra = valid.flatMap((r) =>
    r.accepted && open.has(r.meeting) && !deny.has(r.meeting + ':' + r.accepted)
      ? [{ meeting: r.meeting, scope: r.accepted }]
      : [],
  );
  return {
    known: sample.filter((id) => actual(id)).length,
    available: valid.filter((r) => r.available.includes(actual(r.meeting)!)).length,
    repeated: valid.filter((r) => r.repeated.includes(actual(r.meeting)!)).length,
    withNegative: valid.filter((r) => r.rejected).length,
    ranked: measure('ranked'),
    nearest: measure('nearest'),
    agreed: measure('agreed'),
    accepted: measure('accepted'),
    after: score(sample, extra),
  };
}

type Recording = { id: string; when: string; family?: string };
// An upper bound before requiring the correct project, safe identity, fold
// separation or an eligible execution. Never used as a classifier input.
export function reviewTimeline(
  ws: string,
  docs: Recording[],
  reviews: Review[],
  sample = docs.map((t) => t.id),
) {
  const ids = new Set(sample);
  const byId = new Map(docs.map((d) => [d.id, d]));
  const relevant = reviews.filter((r) => ws && r.workspace === ws && r.at && byId.has(r.meeting));
  const stats = { total: 0, withoutEarlierDecision: 0, withEarlierApproval: 0, withEarlierRejection: 0 };
  for (const q of docs) {
    if (!ids.has(q.id)) continue;
    stats.total++;
    const prior = relevant.filter((r) => {
      const source = byId.get(r.meeting)!;
      return (
        q.when &&
        source.when &&
        r.at < q.when &&
        source.when < q.when &&
        (q.family ?? q.id) !== (source.family ?? source.id)
      );
    });
    if (!prior.length) stats.withoutEarlierDecision++;
    if (prior.some((r) => r.accepted)) stats.withEarlierApproval++;
    if (prior.some((r) => !r.accepted)) stats.withEarlierRejection++;
  }
  return stats;
}

export async function boundaryReplay<T extends Score>(
  db: Client,
  ws: string,
  index: Parameters<typeof boundaryModel>[1],
  catalog: Parameters<typeof boundaryModel>[2],
  refs: Reference[],
  deny: ReadonlySet<string>,
  previous: ReadonlySet<string>,
  holdout: ReadonlySet<string>,
  score: (first: boolean, ids: string[], extra: Link[]) => T,
  docs: Recording[] = index.cards.rows,
) {
  const rows = index.cards.rows;
  const reviews = await readBoundaryReviews(
    db,
    ws,
    rows.map((r) => r.id),
  );
  const predict = boundaryModel(ws, index, catalog, reviews, deny);
  const held = new Set(rows.filter((r) => holdout.has(r.id)).map((r) => r.family));
  const folds = Array.from(
    { length: 5 },
    (_, k) => new Set(rows.filter((r) => held.has(r.family) || foldFor(r.family) === k).map((r) => r.id)),
  );
  const split = (family: string) => (held.has(family) ? holdout : folds[foldFor(family)]);
  const sets = {
    first: rows.map((r) => predict(r.id, 'arrival', previous)),
    cold: rows.map((r) => predict(r.id, 'cold')),
    cross: rows.map((r) => predict(r.id, 'arrival', split(r.family))),
    verified: rows.map((r) => predict(r.id, 'verified', split(r.family))),
    assisted: rows.map((r) => predict(r.id, 'assisted', split(r.family))),
  };
  const variants = [2, 3].map((round) => {
    const mask = Array.from(
      { length: 5 },
      (_, k) =>
        new Set(rows.filter((r) => held.has(r.family) || foldFor(r.family, round) === k).map((r) => r.id)),
    );
    const forecast = (mode: 'arrival' | 'assisted') =>
      rows.map((r) => predict(r.id, mode, mask[foldFor(r.family, round)]));
    return { cross: forecast('arrival'), assisted: forecast('assisted') };
  });
  const stableCross = stableBoundaries([sets.cross, ...variants.map((v) => v.cross)]);
  const stableAssisted = stableBoundaries([sets.assisted, ...variants.map((v) => v.assisted)]);
  return (sample: string[]) => {
    const visible = reviews.filter((r) => sample.includes(r.meeting));
    const singleton = new Map<string, T>();
    const summarize = (input: Boundary[], first: boolean) =>
      boundaryReport(input, sample, refs, deny, (ids, extra) => {
        if (ids.length !== 1 || extra.length) return score(first, ids, extra);
        const key = String(first) + ids[0];
        if (!singleton.has(key)) singleton.set(key, score(first, ids, extra));
        return singleton.get(key)!;
      });
    return {
      timeline: reviewTimeline(ws, docs, reviews, sample),
      positive: visible.filter((r) => r.accepted).length,
      negative: visible.filter((r) => !r.accepted).length,
      first: summarize(sets.first, true),
      cold: summarize(sets.cold, false),
      cross: summarize(sets.cross, true),
      verified: summarize(sets.verified, true),
      assisted: summarize(sets.assisted, false),
      variants: variants.map((v) => ({
        cross: summarize(v.cross, true).accepted,
        assisted: summarize(v.assisted, false).accepted,
      })),
      stableCross: summarize(stableCross, true),
      stableAssisted: summarize(stableAssisted, false),
    };
  };
}
