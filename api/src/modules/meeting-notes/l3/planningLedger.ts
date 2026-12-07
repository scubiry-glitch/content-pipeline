import type { DatabaseAdapter } from '../types.js';
import { normalizeNodeText, textSimilarity } from '../runs/nodeIdentity.js';

interface CommitmentCopy {
  id: string; workspace_id: string; meeting_id: string; canonical_meeting_id: string;
  text: string; state: string; due_day: string | null; person_id?: string | null; owner_name?: string | null;
  evidence_at?: Date | string | null; evidence_meeting_id?: string | null; confidentiality: 'public' | 'internal' | 'secret';
  planning_members?: CommitmentCopy[];
}

// 仅把同场会议不同文档中可一对一匹配的承诺折叠展示，保留每条账本记录及其原文入口。
function sameDelivery(a: CommitmentCopy, b: CommitmentCopy) {
  if (a.meeting_id === b.meeting_id) return false;
  if (a.person_id && b.person_id && a.person_id !== b.person_id) return false;
  if (a.owner_name && b.owner_name && normalizeNodeText(a.owner_name) !== normalizeNodeText(b.owner_name)) return false;
  const first = normalizeNodeText(a.text);
  const second = normalizeNodeText(b.text);
  if (first === second) return !!first;
  if (!a.due_day || Math.min(first.length, second.length) < 12) return false;
  const quantities = (text: string) => (text.match(/\d+(?:\.\d+)?/g) ?? []).join(',');
  return quantities(first) === quantities(second) && textSimilarity(first, second) >= 0.72;
}

function groupCommitmentCopies(rows: CommitmentCopy[]): CommitmentCopy[] {
  const buckets = new Map<string, CommitmentCopy[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.workspace_id, row.canonical_meeting_id, row.due_day, row.state]);
    const bucket = buckets.get(key) ?? [];
    bucket.push(row);
    buckets.set(key, bucket);
  }
  return [...buckets.values()].flatMap(bucket => {
    if (new Set(bucket.map(row => row.meeting_id)).size < 2) return bucket;
    const ordered = bucket.sort((a, b) => Number(b.meeting_id === b.canonical_meeting_id)
      - Number(a.meeting_id === a.canonical_meeting_id) || a.id.localeCompare(b.id));
    const groups: CommitmentCopy[][] = [];
    for (const row of ordered) {
      const matches = groups.filter(group => group.every(other => sameDelivery(row, other))
        && !bucket.some(sibling => sibling !== row && sibling.meeting_id === row.meeting_id && sameDelivery(sibling, group[0])));
      if (matches.length === 1) matches[0].push(row);
      else groups.push([row]);
    }
    return groups.map(group => {
      const [anchor] = group;
      if (group.length === 1) return anchor;
      const latest = group.reduce((best, row) => (new Date(row.evidence_at ?? 0).getTime() > new Date(best.evidence_at ?? 0).getTime() ? row : best));
      const owner = group.find(row => row.person_id) ?? group.find(row => row.owner_name);
      const levels = group.map(row => row.confidentiality);
      return { ...anchor, person_id: owner?.person_id, owner_name: owner?.owner_name, evidence_at: latest.evidence_at,
        evidence_meeting_id: latest.evidence_meeting_id, confidentiality: levels.includes('secret') ? 'secret' : levels.includes('internal') ? 'internal' : 'public',
        planning_members: group };
    });
  });
}

/** 可见的 L3 账本、来源会议和最近一次有效的业务证据。使用业务日期，未注明会议日期的归档件不以入库时间冒充新事件。 */
export async function readPlanningLedger(db: Pick<DatabaseAdapter, 'query'>, opts: {
  workspaceId: string | null; scopeId: string | null; nowIso: string;
  recentStart: string; nextEnd: string; savedIds: string[];
}) {
  const params = [opts.workspaceId, opts.scopeId, opts.nowIso, opts.recentStart, opts.nextEnd, opts.savedIds];
  const sources = {
    commitment: { view: 'v_commitment_ledger', table: 'mn_commitments', rels: ['progresses', 'completes', 'cancels', 'slipped'] },
    decision: { view: 'v_decision_lineage', table: 'mn_decisions', rels: ['supersedes', 'needs_review', 'reaffirms'] },
    assumption: { view: 'v_assumption_status', table: 'mn_assumptions', rels: ['confirms', 'falsifies'] },
  };
  async function read(kind: keyof typeof sources) {
    const { view, table, rels } = sources[kind];
    const dueWindow = kind === 'commitment'
      ? `OR (v.due_at AT TIME ZONE 'Australia/Sydney')::date BETWEEN $4::date AND $5::date
         OR (cardinality($6::uuid[]) > 0 AND COALESCE(canonical.canonical_meeting_id, v.meeting_id::text) IN (
           SELECT COALESCE(sm.canonical_meeting_id, pinned.meeting_id::text) FROM mn_commitments pinned
             LEFT JOIN mn_meeting_same_as sm ON sm.workspace_id=v.workspace_id AND sm.meeting_id=pinned.meeting_id::text
            WHERE pinned.workspace_id=v.workspace_id AND pinned.id=ANY($6::uuid[])))`
      : '';
    const canonicalFields = kind === 'commitment'
      ? "COALESCE(canonical.canonical_meeting_id, v.meeting_id::text) AS canonical_meeting_id, (v.due_at AT TIME ZONE 'Australia/Sydney')::date::text AS due_day,"
      : '';
    const canonicalJoin = kind === 'commitment'
      ? 'LEFT JOIN mn_meeting_same_as canonical ON canonical.workspace_id=v.workspace_id AND canonical.meeting_id=v.meeting_id::text'
      : '';
    const { rows } = await db.query(
      `WITH meetings AS MATERIALIZED (
           SELECT a.id, a.workspace_id, a.created_at, a.confidentiality,
                  COALESCE(mn_try_timestamptz(a.metadata->>'occurred_at'),
                           mn_try_timestamptz(a.metadata->>'meeting_date'),
                           mn_try_timestamptz(a.metadata->'analysis'->>'date')) AS meeting_date
             FROM assets a
            WHERE (a.type IN ('meeting_note','meeting_minutes') OR a.metadata ? 'meeting_kind')
              AND ($1::uuid IS NULL OR a.workspace_id = $1 OR a.workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
         )
       SELECT v.*, ${canonicalFields} GREATEST(m.meeting_date, ev.business_at) AS evidence_at,
              CASE WHEN ev.business_at >= m.meeting_date OR m.meeting_date IS NULL
                   THEN COALESCE(ev.meeting_id, v.meeting_id) ELSE v.meeting_id END AS evidence_meeting_id,
              CASE WHEN ev.business_at >= m.meeting_date OR m.meeting_date IS NULL THEN ev.id END AS evidence_id,
              CASE
                WHEN 'secret' IN (n.confidentiality, m.confidentiality, ev.confidentiality) THEN 'secret'
                WHEN n.confidentiality = 'public' AND COALESCE(m.confidentiality, 'public') = 'public'
                     AND COALESCE(ev.confidentiality, 'public') = 'public' THEN 'public'
                ELSE 'internal'
              END AS confidentiality
         FROM ${view} v JOIN ${table} n ON n.id = v.id
         ${canonicalJoin}
         LEFT JOIN meetings origin ON origin.id = v.meeting_id::text AND origin.workspace_id = v.workspace_id
         CROSS JOIN LATERAL (SELECT origin.confidentiality, CASE WHEN origin.meeting_date <= $3::timestamptz
                                    THEN origin.meeting_date END AS meeting_date) m
         LEFT JOIN LATERAL (
           SELECT r.id, r.meeting_id, em.confidentiality, evidence.business_at
             FROM mn_relations r
             LEFT JOIN meetings em ON em.id = r.meeting_id::text AND em.workspace_id = v.workspace_id
             CROSS JOIN LATERAL (SELECT COALESCE(em.meeting_date, CASE WHEN
               date_trunc('milliseconds', r.meeting_date) IS DISTINCT FROM date_trunc('milliseconds', em.created_at)
               THEN r.meeting_date END) AS business_at) evidence
            WHERE r.workspace_id = v.workspace_id AND r.dst_id = v.id AND r.dst_type = $7
              AND r.status = 'active' AND r.rel = ANY($8::text[])
              AND evidence.business_at <= $3::timestamptz
            ORDER BY business_at DESC, r.created_at DESC, r.id LIMIT 1
         ) ev ON TRUE
        WHERE ($1::uuid IS NULL OR v.workspace_id = $1 OR v.workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
          AND ($2::uuid IS NULL OR $2 = ANY(v.scope_ids))
          AND ((GREATEST(m.meeting_date, ev.business_at) AT TIME ZONE 'Australia/Sydney')::date
                  BETWEEN $4::date AND $5::date ${dueWindow} OR v.id = ANY($6::uuid[]))
        ORDER BY evidence_at DESC NULLS LAST, v.id`,
      [...params, 'mn.' + kind, rels],
    );
    return rows;
  }
  const commitments = groupCommitmentCopies(await read('commitment'));
  const decisions = await read('decision');
  const assumptions = await read('assumption');
  return { commitments, decisions, assumptions };
}
