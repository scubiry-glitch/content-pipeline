// api/src/modules/meeting-notes/l3/personDossierService.ts
// 人物单页（Person Dossier）聚合查询服务（ADR-006 P2.4 / PRD-014 M2，纯 L3 SQL 读取，零 LLM）

import type { DatabaseAdapter } from '../types.js';
import { buildViewMeta, type ViewMeta, type ViewMetaRowLike } from '../../../kernel/contracts/index.js';
import { profileFields } from '../review/profileEvidence.js';
import { evidenceDirectory, loadProfileEvidence } from '../review/profileEvidenceStore.js';
import type { PersonDossierOptions, PersonDossierResult } from './personDossierTypes.js';

export type { PersonDossierOptions, PersonDossierResult } from './personDossierTypes.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function wsClause(col: string, idx: number): string {
  return `(${col} = $${idx}::uuid OR ${col} IN (SELECT id FROM workspaces WHERE is_shared))`;
}

function isoOrNull(v: unknown): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

export async function listPeopleV1(
  db: DatabaseAdapter,
  workspaceId: string | null,
  opts: { q?: string; limit?: number } = {},
): Promise<{ items: Array<{ id: string; name: string; role: string | null; org: string | null }>; meta: ViewMeta }> {
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? 50)), 200);
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (workspaceId) {
    params.push(workspaceId);
    clauses.push(wsClause('workspace_id', params.length));
  }
  if (opts.q && opts.q.trim()) {
    params.push(`%${opts.q.trim()}%`);
    clauses.push(`(canonical_name ILIKE $${params.length} OR EXISTS (SELECT 1 FROM unnest(COALESCE(aliases, '{}'::text[])) al WHERE al ILIKE $${params.length}))`);
  }
  params.push(limit);
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await db.query(
    `SELECT id::text AS id, canonical_name AS name, role, org, created_at, updated_at
       FROM mn_people
       ${where}
      ORDER BY updated_at DESC NULLS LAST, canonical_name ASC
      LIMIT $${params.length}`,
    params,
  );
  const rows = res.rows ?? [];
  return {
    items: rows.map((r: any) => ({
      id: String(r.id),
      name: String(r.name),
      role: r.role ?? null,
      org: r.org ?? null,
    })),
    meta: buildViewMeta(rows.map((r: any) => ({ source: 'staged', updated_at: r.updated_at, created_at: r.created_at, display_state: 'ok' }))),
  };
}

export async function getPersonDossier(
  db: DatabaseAdapter,
  workspaceId: string | null,
  personId: string,
  opts: PersonDossierOptions = {},
): Promise<PersonDossierResult | null> {
  if (!UUID_RE.test(personId)) return null;

  const pParams: unknown[] = workspaceId ? [personId, workspaceId] : [personId];
  const pRes = await db.query(
    `SELECT id::text AS id, workspace_id::text AS workspace_id, canonical_name, aliases, role, org, created_at, updated_at
       FROM mn_people
      WHERE id = $1::uuid
        ${workspaceId ? `AND ${wsClause('workspace_id', 2)}` : ''}
      LIMIT 1`,
    pParams,
  );
  const personRow = pRes.rows?.[0];
  if (!personRow) return null;

  const scopeId = opts.scopeId && UUID_RE.test(opts.scopeId) ? opts.scopeId : null;
  const meetingId = opts.meetingId && UUID_RE.test(opts.meetingId) ? opts.meetingId : null;
  const days = typeof opts.days === 'number' && Number.isFinite(opts.days) && opts.days > 0 ? Math.min(3650, Math.floor(opts.days)) : null;

  const safeQuery = async (sql: string, params: unknown[]) => {
    try {
      const r = await db.query(sql, params);
      return r.rows ?? [];
    } catch {
      return [];
    }
  };

  const wsFilter = (col: string, idx: number) => (workspaceId ? `AND ${wsClause(col, idx)}` : '');
  const baseParams: unknown[] = workspaceId ? [personId, workspaceId] : [personId];

  // 为承诺/决策构建可选 scopeId / meetingId / days 过滤条件
  const extraClauses = (alias: string, hasScopeIds: boolean, meetingCol: string, dateCol: string) => {
    const p: unknown[] = [...baseParams];
    const conds: string[] = [];
    if (scopeId && hasScopeIds) {
      p.push(scopeId);
      conds.push(`$${p.length}::uuid = ANY(${alias}.scope_ids)`);
    }
    if (meetingId) {
      p.push(meetingId);
      conds.push(`${alias}.${meetingCol}::text = $${p.length}`);
    }
    if (days) {
      p.push(days);
      conds.push(`${alias}.${dateCol} >= NOW() - ($${p.length}::int || ' days')::interval`);
    }
    return { sql: conds.length ? `AND ${conds.join(' AND ')}` : '', params: p };
  };

  const cmtF = extraClauses('v', true, 'meeting_id', 'created_at');
  const decF = extraClauses('v', true, 'meeting_id', 'created_at');
  const qF = extraClauses('v', true, 'first_meeting', 'created_at');

  const [relRows, cmtRows, decRows, jdgRows, qRows, driftRows, roleRows, silenceRows, meetingRows] = await Promise.all([
    safeQuery(
      `SELECT commit_total, commit_done, commit_slipped, commit_kept_rate,
              assumption_hit_rate, counterfactual_accuracy, sample_n, display_state, proposed_relation_count
         FROM v_person_reliability
        WHERE person_id = $1::uuid ${wsFilter('workspace_id', 2)}
        LIMIT 1`,
      baseParams,
    ),
    safeQuery(
      `SELECT v.id::text AS id, v.text, v.state, v.progress, v.due_at, v.overdue_days,
              v.meeting_id::text AS meeting_id, m.title AS meeting_title, m.meeting_date,
              v.source, v.created_at, v.updated_at, v.display_state, v.proposed_relation_count
         FROM v_commitment_ledger v
         LEFT JOIN v_mn_meeting m ON m.id::text = v.meeting_id::text
        WHERE v.person_id = $1::uuid ${wsFilter('v.workspace_id', 2)} ${cmtF.sql}
        ORDER BY v.updated_at DESC NULLS LAST
        LIMIT 100`,
      cmtF.params,
    ),
    safeQuery(
      `SELECT v.id::text AS id, v.title, v.rationale, v.is_current, v.needs_review,
              v.meeting_id::text AS meeting_id, m.title AS meeting_title,
              v.source, v.created_at, v.updated_at, v.display_state, v.proposed_relation_count
         FROM v_decision_lineage v
         LEFT JOIN v_mn_meeting m ON m.id::text = v.meeting_id::text
        WHERE v.proposer_person_id = $1::uuid ${wsFilter('v.workspace_id', 2)} ${decF.sql}
        ORDER BY v.created_at DESC NULLS LAST
        LIMIT 60`,
      decF.params,
    ),
    safeQuery(
      `SELECT v.id::text AS id, v.text, v.domain, v.reuse_count,
              v.abstracted_from_meeting_id::text AS meeting_id,
              v.source, v.created_at, v.updated_at, v.display_state, v.proposed_relation_count
         FROM v_judgment_reuse v
        WHERE v.author_person_id = $1::uuid ${wsFilter('v.workspace_id', 2)}
        ORDER BY v.reuse_count DESC NULLS LAST, v.created_at DESC NULLS LAST
        LIMIT 40`,
      baseParams,
    ),
    safeQuery(
      `SELECT v.id::text AS id, v.text, v.status, v.times_raised,
              v.first_meeting::text AS first_meeting_id,
              v.source, v.created_at, v.updated_at, v.display_state, v.proposed_relation_count
         FROM v_question_ledger v
        WHERE v.owner_person_id = $1::uuid ${wsFilter('v.workspace_id', 2)} ${qF.sql}
        ORDER BY v.times_raised DESC NULLS LAST, v.created_at DESC NULLS LAST
        LIMIT 50`,
      qF.params,
    ),
    safeQuery(
      `SELECT id::text AS id, topic_id, points, updated_at
         FROM mn_belief_drift_series
        WHERE person_id = $1::uuid ${wsFilter('workspace_id', 2)}
        ORDER BY updated_at DESC NULLS LAST
        LIMIT 20`,
      baseParams,
    ),
    safeQuery(
      `SELECT role_label, COUNT(*)::int AS cnt
         FROM mn_role_trajectory_points
        WHERE person_id = $1::uuid ${wsFilter('workspace_id', 2)}
        GROUP BY role_label
        ORDER BY cnt DESC`,
      baseParams,
    ),
    safeQuery(
      `SELECT s.id::text AS id, s.topic_id, s.anomaly_score, s.meeting_id::text AS meeting_id, m.title AS meeting_title
         FROM mn_silence_signals s
         LEFT JOIN v_mn_meeting m ON m.id::text = s.meeting_id::text
        WHERE s.person_id = $1::uuid ${wsFilter('s.workspace_id', 2)}
        ORDER BY s.anomaly_score DESC NULLS LAST, s.computed_at DESC NULLS LAST
        LIMIT 20`,
      baseParams,
    ),
    safeQuery(
      `SELECT DISTINCT m.id::text AS id, m.title, m.meeting_date, mp.role
         FROM (
           SELECT meeting_id::text AS mid, role FROM mn_meeting_participants WHERE confirmed_person_id = $1::uuid
           UNION
           SELECT meeting_id::text AS mid, NULL AS role FROM mn_commitments WHERE person_id = $1::uuid AND node_status = 'active'
           UNION
           SELECT meeting_id::text AS mid, NULL AS role FROM mn_decisions WHERE proposer_person_id = $1::uuid AND node_status = 'active'
           UNION
           SELECT meeting_id::text AS mid, role_label AS role FROM mn_role_trajectory_points WHERE person_id = $1::uuid
         ) mp
         JOIN v_mn_meeting m ON m.id::text = mp.mid
        WHERE 1=1 ${wsFilter('m.workspace_id', 2)}
        ORDER BY m.meeting_date DESC NULLS LAST
        LIMIT 50`,
      baseParams,
    ),
  ]);

  const rel = relRows[0] ?? null;
  const summary = { total: 0, done: 0, onTrack: 0, atRisk: 0, slipped: 0, cancelled: 0 };
  const commitments = cmtRows.map((c: any) => {
    summary.total += 1;
    if (c.state === 'done') summary.done += 1;
    else if (c.state === 'on_track') summary.onTrack += 1;
    else if (c.state === 'at_risk') summary.atRisk += 1;
    else if (c.state === 'slipped') summary.slipped += 1;
    else if (c.state === 'cancelled') summary.cancelled += 1;
    return {
      id: String(c.id),
      text: String(c.text ?? ''),
      state: String(c.state ?? 'on_track'),
      progress: c.progress == null ? null : Number(c.progress),
      dueAt: isoOrNull(c.due_at),
      overdueDays: c.overdue_days == null ? null : Number(c.overdue_days),
      meetingId: c.meeting_id ?? null,
      meetingTitle: c.meeting_title ?? null,
      meetingDate: isoOrNull(c.meeting_date),
      proposedRelationCount: Number(c.proposed_relation_count ?? 0),
    };
  });

  const stanceEvolution = driftRows.map((dr: any) => ({
    id: String(dr.id),
    topic: String(dr.topic_id ?? '未命名议题'),
    points: Array.isArray(dr.points)
      ? dr.points.map((pt: any) => ({
          meeting: String(pt.meeting ?? pt.meetingId ?? ''),
          date: String(pt.date ?? ''),
          value: String(pt.value ?? pt.stance ?? ''),
          confidence: pt.confidence == null ? undefined : Number(pt.confidence),
          note: pt.note ? String(pt.note) : undefined,
        }))
      : [],
  }));

  // 聚合此人关切议题：drift topic + silence topic + judgment domain + decision titles
  const topicAgg = new Map<string, { roleCount: number; latestStance: string | null; meetings: Set<string> }>();
  const addTopic = (name: string, stance: string | null, mid?: string | null) => {
    const clean = name.trim();
    if (!clean) return;
    const cur = topicAgg.get(clean) ?? { roleCount: 0, latestStance: null, meetings: new Set<string>() };
    cur.roleCount += 1;
    if (stance) cur.latestStance = stance;
    if (mid) cur.meetings.add(mid);
    topicAgg.set(clean, cur);
  };
  for (const s of stanceEvolution) {
    const last = s.points[s.points.length - 1];
    addTopic(s.topic, last ? last.value : null, last?.meeting ?? null);
  }
  for (const j of jdgRows) if (j.domain) addTopic(String(j.domain), null, j.meeting_id);
  for (const d of decRows) addTopic(String(d.title ?? '').slice(0, 48), '提出决议', d.meeting_id);
  for (const si of silenceRows) if (si.topic_id) addTopic(String(si.topic_id), '曾沉默', si.meeting_id);

  const topics = [...topicAgg.entries()]
    .map(([topic, info]) => ({
      topic,
      roleCount: info.roleCount,
      latestStance: info.latestStance,
      meetingCount: Math.max(1, info.meetings.size),
    }))
    .sort((a, b) => b.roleCount - a.roleCount)
    .slice(0, 12);

  // 去重会议列表
  const seenMeetings = new Set<string>();
  const meetings = meetingRows
    .filter((m: any) => {
      const id = String(m.id);
      if (seenMeetings.has(id)) return false;
      seenMeetings.add(id);
      return true;
    })
    .map((m: any) => ({
      id: String(m.id),
      title: String(m.title ?? '未命名会议'),
      meetingDate: isoOrNull(m.meeting_date),
      role: m.role ?? null,
    }));

  const metaRows: ViewMetaRowLike[] = [...cmtRows, ...decRows, ...jdgRows, ...qRows];
  const sampleN = Number(rel?.sample_n ?? summary.total);
  const meta = buildViewMeta(metaRows, {
    forceDegraded: metaRows.length > 0 && sampleN < 3,
  });

  const owner = personRow.workspace_id;
  const identityEvidence = owner && (!workspaceId || owner === workspaceId)
    ? (await loadProfileEvidence(db, owner, await evidenceDirectory(db, owner, personId), true)).get(personId)
    : null;
  return {
    identityEvidence: identityEvidence ?? { facts: [], attendance: [] },
    person: {
      id: String(personRow.id),
      name: String(personRow.canonical_name ?? ''),
      ...profileFields({ aliases: Array.isArray(personRow.aliases) ? personRow.aliases.map(String) : [],
        role: personRow.role ?? null, org: personRow.org ?? null }, identityEvidence?.facts ?? []),
    },
    reliability: {
      commitTotal: Number(rel?.commit_total ?? summary.total),
      commitDone: Number(rel?.commit_done ?? summary.done),
      commitSlipped: Number(rel?.commit_slipped ?? summary.slipped),
      commitKeptRate: rel?.commit_kept_rate == null ? null : Number(rel.commit_kept_rate),
      assumptionHitRate: rel?.assumption_hit_rate == null ? null : Number(rel.assumption_hit_rate),
      counterfactualAccuracy: rel?.counterfactual_accuracy == null ? null : Number(rel.counterfactual_accuracy),
      sampleN,
      displayState: String(rel?.display_state ?? (sampleN >= 3 ? 'ok' : 'degraded')),
    },
    topics,
    stanceEvolution,
    roleDistribution: roleRows.map((r: any) => ({ role: String(r.role_label ?? '未知'), count: Number(r.cnt ?? 0) })),
    commitments: { summary, items: commitments },
    decisions: decRows.map((d: any) => ({
      id: String(d.id),
      title: String(d.title ?? ''),
      rationale: d.rationale ?? null,
      isCurrent: d.is_current !== false,
      needsReview: Boolean(d.needs_review),
      meetingId: d.meeting_id ?? null,
      meetingTitle: d.meeting_title ?? null,
      createdAt: isoOrNull(d.created_at),
    })),
    judgments: jdgRows.map((j: any) => ({
      id: String(j.id),
      text: String(j.text ?? ''),
      domain: j.domain ?? null,
      reuseCount: Number(j.reuse_count ?? 0),
      meetingId: j.meeting_id ?? null,
    })),
    questions: qRows.map((q: any) => ({
      id: String(q.id),
      text: String(q.text ?? ''),
      status: String(q.status ?? 'open'),
      timesRaised: Number(q.times_raised ?? 1),
      firstMeetingId: q.first_meeting_id ?? null,
    })),
    silences: silenceRows.map((s: any) => ({
      id: String(s.id),
      topic: String(s.topic_id ?? ''),
      anomalyScore: s.anomaly_score == null ? null : Number(s.anomaly_score),
      meetingId: s.meeting_id ?? null,
      meetingTitle: s.meeting_title ?? null,
    })),
    meetings,
    meta,
  };
}
