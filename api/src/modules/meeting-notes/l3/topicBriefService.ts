// api/src/modules/meeting-notes/l3/topicBriefService.ts
// 议题优先视图 DB 聚合读取服务（ADR-006 P2.2，纯 L1/L2 + v_* 查询，零 LLM）

import type { DatabaseAdapter } from '../types.js';
import { currentTensionReviewsSql, reviewedTensionFields, tensionReviewAnchors } from './tensionSourceReview.js';
import { collectTopicSourceEvidence } from './topicSourceEvidence.js';
import { buildStage0 } from '../runs/staged/stage0.js';
import { addMeetingFollowUps, meetingQuestionEvidence, meetingRaiseReviewJoin, type MeetingQuestionRow } from './meetingQuestionEvidence.js';
import {
  assembleTopicBriefs,
  questionAnchorMeeting,
  type RawAgendaItemRow,
  type RawAgendaMemberRow,
  type RawAssumptionRow,
  type RawClaimRow,
  type RawStanceRow,
  type RawCommitmentRow,
  type RawCounterfactualRow,
  type RawDecisionRow,
  type RawJudgmentRow,
  type RawQuestionRow,
  type RawRelationRow,
  type RawRiskRow,
  type RawTensionRow,
  type TopicBriefsResult,
} from './topicCluster.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function wsClause(col: string, paramIndex: number): string {
  return `(${col} = $${paramIndex}::uuid OR ${col} IN (SELECT id FROM workspaces WHERE is_shared))`;
}

// Legacy run pointers can be absent or non-UUID. Only a run in the question's
// workspace belonging to one of its meetings can identify the source transcript.
const questionRunJoin = `LEFT JOIN mn_runs qr
  ON qr.id = CASE WHEN q.metadata->>'runId' ~* '${UUID_RE.source}' THEN (q.metadata->>'runId')::uuid END
 AND qr.workspace_id = q.workspace_id
 AND qr.scope_kind = 'meeting'
 AND qr.scope_id IN (q.first_raised_meeting_id, q.last_raised_meeting_id)`;

async function fetchQuoteHitRate(
  db: DatabaseAdapter,
  workspaceId: string | null,
  scopeKind: 'meeting' | 'scope',
  targetId: string,
  onReadError: () => void,
): Promise<number | null> {
  if (!UUID_RE.test(targetId)) return null;
  try {
    const res = await db.query(
      `SELECT COALESCE(r.metadata #>> '{qualityReport,quotes,hitRate}',
                       r.metadata #>> '{qualityReport,quoteMatchRate}') AS rate
         FROM mn_runs r
         LEFT JOIN assets a ON $2 = 'meeting' AND a.id = ($3::uuid)::text AND a.workspace_id = r.workspace_id
        WHERE ($1::uuid IS NULL OR r.workspace_id = $1::uuid)
          AND (
            ($2 = 'meeting' AND (r.scope_id = $3::uuid OR r.trigger_meeting_id = $3::uuid))
            OR ($2 = 'scope' AND r.scope_id = $3::uuid)
          )
          AND (r.state = 'succeeded' OR ($2 = 'meeting' AND r.state = 'running'
               AND a.metadata #>> '{analysis,_generated,runId}' = r.id::text))
          AND r.metadata ? 'qualityReport'
          AND (a.metadata #>> '{analysis,_generated,runId}' IS NULL
               OR r.id::text = a.metadata #>> '{analysis,_generated,runId}')
        ORDER BY r.created_at DESC
        LIMIT 1`,
      [workspaceId, scopeKind, targetId],
    );
    const val = res.rows?.[0]?.rate;
    const num = val == null ? null : Number(val);
    return num !== null && Number.isFinite(num) ? num : null;
  } catch {
    onReadError();
    return null;
  }
}

export async function getMeetingTopicBriefs(
  db: DatabaseAdapter,
  workspaceId: string | null,
  meetingId: string,
  excerptAccess?: 'workspace' | 'admin' | 'share',
): Promise<TopicBriefsResult | null> {
  const includeSourceExcerpts = Boolean(workspaceId && ['workspace', 'share'].includes(excerptAccess ?? '')) || (!workspaceId && excerptAccess === 'admin');
  // 1. 校验会议存在与工作区归属
  const mParams: unknown[] = workspaceId ? [meetingId, workspaceId] : [meetingId];
  const mRes = await db.query(
    `SELECT m.id::text AS id, m.title ${includeSourceExcerpts ? `, a.content,
              (SELECT ${currentTensionReviewsSql} FROM (SELECT a.metadata, a.content) AS source_asset) AS tension_reviews` : ''}
       FROM v_mn_meeting m
       ${includeSourceExcerpts ? `LEFT JOIN assets a ON a.id = m.id AND a.workspace_id = m.workspace_id ${workspaceId ? 'AND a.workspace_id = $2::uuid' : ''}` : ''}
      WHERE m.id::text = $1
        ${workspaceId ? `AND ${wsClause('m.workspace_id', 2)}` : ''}
      LIMIT 1`,
    mParams,
  );
  const meeting = mRes.rows?.[0];
  if (!meeting) return null;

  const wsFilter = workspaceId ? `AND ${wsClause('v.workspace_id', 2)}` : '';
  const params: unknown[] = workspaceId ? [meetingId, workspaceId] : [meetingId];

  let aggregationFailed = false;
  const safeQuery = async <T>(sql: string, p: unknown[]): Promise<T[]> => {
    try {
      const r = await db.query(sql, p);
      return (r.rows ?? []) as T[];
    } catch {
      aggregationFailed = true;
      return [];
    }
  };

  const [decisions, commitments, assumptions, questions, risks, judgments, tensions, counterfactuals, relations, quoteHitRate] =
    await Promise.all([
      safeQuery<RawDecisionRow>(
        `SELECT v.id::text AS id, v.meeting_id::text AS meeting_id, v.title, v.rationale,
                v.proposer_person_id::text AS proposer_person_id, v.proposer_name,
                v.is_current, v.needs_review, v.review_reason, v.weakest_assumption_grade,
                v.source, v.created_at, v.updated_at, v.display_state, v.proposed_relation_count,
                d.anchor_turns ${includeSourceExcerpts ? `, d.metadata->>'quote' AS source_quote` : ''},
                d.metadata->>'origin' AS origin, d.metadata->'summaryConflict' AS summary_conflict
           FROM v_decision_lineage v
           JOIN mn_decisions d ON d.id = v.id
          WHERE v.meeting_id::text = $1 ${wsFilter}`,
        params,
      ),
      safeQuery<RawCommitmentRow>(
        `SELECT v.id::text AS id, v.meeting_id::text AS meeting_id, v.person_id::text AS person_id,
                v.owner_name, v.raw_name, v.text, v.state, v.progress, v.due_at, v.overdue_days,
                v.unowned, v.source, v.created_at, v.updated_at, v.display_state, v.proposed_relation_count,
                c.anchor_turns ${includeSourceExcerpts ? `, c.evidence_refs` : ''},
                CASE WHEN c.evidence_refs @> '[{"source":"summary"}]'::jsonb THEN 'summary' END AS origin,
                CASE WHEN jsonb_typeof(c.evidence_refs) = 'array' THEN (SELECT jsonb_build_object('quote', e->>'quote', 'note', e->>'note')
                   FROM jsonb_array_elements(c.evidence_refs) e WHERE e->>'source' = 'summary_conflict' LIMIT 1) END AS summary_conflict
           FROM v_commitment_ledger v
           JOIN mn_commitments c ON c.id = v.id
          WHERE v.meeting_id::text = $1 ${wsFilter}`,
        params,
      ),
      safeQuery<RawAssumptionRow>(
        `SELECT v.id::text AS id, v.meeting_id::text AS meeting_id, v.text, v.grade, v.state,
                v.affected_decisions, v.source, v.created_at, v.updated_at, v.display_state,
                v.proposed_relation_count, a.anchor_turns ${includeSourceExcerpts ? `, a.metadata->>'quote' AS source_quote` : ''},
                a.metadata->>'origin' AS origin, a.metadata->'summaryConflict' AS summary_conflict
           FROM v_assumption_status v
           JOIN mn_assumptions a ON a.id = v.id
          WHERE v.meeting_id::text = $1 ${wsFilter}`,
        params,
      ),
      safeQuery<MeetingQuestionRow>(
        `SELECT v.id::text AS id, v.first_meeting::text AS first_meeting, v.last_meeting::text AS last_meeting,
                v.text, v.status, v.times_raised, v.owner_person_id::text AS owner_person_id,
                v.owner_name, v.source, v.created_at, v.updated_at, v.display_state,
                v.proposed_relation_count, q.anchor_turns ${includeSourceExcerpts ? `, q.metadata->>'quote' AS source_quote` : ''}, qr.scope_id::text AS anchor_run_meeting,
                raise_review.disposition AS reviewed_disposition, raise_review.status AS reviewed_status
                ${includeSourceExcerpts ? ', raise_review.evidence AS reviewed_evidence' : ''},
                q.metadata->>'origin' AS origin, q.metadata->'summaryConflict' AS summary_conflict
           FROM v_question_ledger v
           JOIN mn_open_questions q ON q.id = v.id
           ${questionRunJoin}
           ${meetingRaiseReviewJoin}
          WHERE (v.first_meeting::text = $1 OR v.last_meeting::text = $1) ${wsFilter}`,
        params,
      ),
      safeQuery<RawRiskRow>(
        `SELECT v.id::text AS id, v.first_meeting, v.text, v.severity, v.heat, v.trend,
                v.has_action, v.source, v.created_at, v.updated_at, v.display_state,
                v.proposed_relation_count, r.anchor_turns ${includeSourceExcerpts ? `, r.metadata->>'quote' AS source_quote` : ''},
                r.metadata->>'origin' AS origin, r.metadata->'summaryConflict' AS summary_conflict
           FROM v_risk_heat v
           JOIN mn_risks r ON r.id = v.id
          WHERE v.first_meeting = $1 ${wsFilter}`,
        params,
      ),
      safeQuery<RawJudgmentRow>(
        `SELECT v.id::text AS id, v.abstracted_from_meeting_id::text AS abstracted_from_meeting_id,
                v.author_person_id::text AS author_person_id, p.canonical_name AS author_name,
                v.text, v.domain, v.source, v.created_at, v.updated_at, v.display_state,
                v.proposed_relation_count, j.anchor_turns, j.metadata->>'quote' AS source_quote
           FROM v_judgment_reuse v
           JOIN mn_judgments j ON j.id = v.id
           LEFT JOIN mn_people p ON p.id = v.author_person_id
          WHERE v.abstracted_from_meeting_id::text = $1 ${wsFilter}`,
        params,
      ),
      safeQuery<RawTensionRow>(
        `SELECT t.id::text AS id, t.meeting_id, t.topic, t.summary, t.intensity,
                t.between_ids, t.source, t.computed_at AS updated_at, t.moments,
                t.meta->>'conflict' AS conflict,
                CASE WHEN t.source = 'staged' AND t.meta->>'manualOverride' IS DISTINCT FROM 'true' THEN t.meta->>'runId' END AS stage_run,
                ARRAY(
                  SELECT mp.canonical_name
                    FROM unnest(t.between_ids) WITH ORDINALITY AS party(person_id, ord)
                    LEFT JOIN mn_people mp ON mp.id = party.person_id
                   ORDER BY party.ord
                ) AS between_names
           FROM mn_tensions t
          WHERE t.meeting_id::text = $1
            ${workspaceId ? `AND ${wsClause('t.workspace_id', 2)}` : ''}`,
        params,
      ),
      safeQuery<RawCounterfactualRow>(
        `SELECT cf.id::text AS id, cf.meeting_id::text AS meeting_id, cf.rejected_path,
                cf.rejected_at_decision_id::text AS rejected_at_decision_id,
                cf.rejected_by_person_id::text AS rejected_by_person_id,
                p.canonical_name AS rejected_by_name, cf.anchor_turns, cf.source, cf.updated_at
           FROM mn_counterfactuals cf
           LEFT JOIN mn_people p ON p.id = cf.rejected_by_person_id
          WHERE cf.node_status = 'active'
            AND cf.meeting_id::text = $1
            ${workspaceId ? `AND ${wsClause('cf.workspace_id', 2)}` : ''}`,
        params,
      ),
      safeQuery<RawRelationRow>(
        `SELECT r.id::text AS id, r.src_type, r.src_id::text AS src_id,
                r.dst_type, r.dst_id::text AS dst_id, r.rel, r.status,
                ce.canonical_name AS entity_name
           FROM mn_relations r
           LEFT JOIN content_entities ce
             ON r.dst_type IN ('content.entity', 'ce.entity') AND ce.id = r.dst_id
          WHERE r.meeting_id::text = $1
            AND r.status IN ('active', 'proposed')
            ${workspaceId ? `AND ${wsClause('r.workspace_id', 2)}` : ''}`,
        params,
      ),
      fetchQuoteHitRate(db, workspaceId, 'meeting', meetingId, () => { aggregationFailed = true; }),
    ]);

  // G6.1 · 议程项 / 事实 / 立场：可选数据（053 迁移前表不存在），读失败不算聚合降级
  const optionalQuery = async <T>(sql: string, p: unknown[]): Promise<T[]> => {
    try {
      const r = await db.query(sql, p);
      return (r.rows ?? []) as T[];
    } catch {
      return [];
    }
  };
  const agendaWs = (alias: string) => (workspaceId ? `AND ${wsClause(`${alias}.workspace_id`, 2)}` : '');
  const [agendaItems, agendaMembers, claims, stanceRows] = await Promise.all([
    optionalQuery<RawAgendaItemRow>(
      `SELECT i.id::text AS id, i.ord, i.title, i.anchor_turns
         FROM mn_agenda_items i
        WHERE i.meeting_id::text = $1 ${agendaWs('i')}
        ORDER BY i.ord`,
      params,
    ),
    optionalQuery<RawAgendaMemberRow>(
      `SELECT m.agenda_item_id::text AS agenda_item_id, m.node_type, m.node_id::text AS node_id
         FROM mn_agenda_members m
         JOIN mn_agenda_items i ON i.id = m.agenda_item_id
        WHERE i.meeting_id::text = $1 ${agendaWs('i')}`,
      params,
    ),
    optionalQuery<RawClaimRow>(
      `SELECT k.id::text AS id, k.meeting_id::text AS meeting_id, k.text,
              k.speaker_person_id::text AS speaker_person_id, COALESCE(p.canonical_name, k.speaker_raw_name) AS speaker_name,
              k.anchor_turns, k.source, k.origin, k.summary_conflict, k.created_at, k.updated_at ${includeSourceExcerpts ? ', k.quote AS source_quote' : ''}
         FROM mn_claims k
         LEFT JOIN mn_people p ON p.id = k.speaker_person_id
        WHERE k.meeting_id::text = $1 ${agendaWs('k')}`,
      params,
    ),
    optionalQuery<RawStanceRow>(
      `SELECT s.id::text AS id, s.meeting_id::text AS meeting_id, s.person_id::text AS person_id,
              COALESCE(p.canonical_name, s.raw_name) AS person_name, s.stance, s.text, s.reported,
              s.anchor_turns, s.source, s.created_at, s.updated_at ${includeSourceExcerpts ? ', s.quote AS source_quote' : ''}
         FROM mn_stances s
         LEFT JOIN mn_people p ON p.id = s.person_id
        WHERE s.meeting_id::text = $1 ${agendaWs('s')}`,
      params,
    ),
  ]);

  const turns = includeSourceExcerpts && meeting.content ? buildStage0({ content: meeting.content }).turns : undefined;
  const isSourceTurn = (n: number) => turns?.[n - 1]?.n === n;
  function checkAnchors<T extends { anchor_turns?: number[] | null }>(row: T, quote?: string | null): T {
    if (!turns || !row.anchor_turns?.length) return row;
    const valid = row.anchor_turns.filter(isSourceTurn);
    if (valid.length === row.anchor_turns.length) return row;
    const literal = quote?.trim();
    if (!valid.length && literal && literal.length >= 6) {
      const matches = turns.filter(turn => turn.text.includes(literal));
      if (matches.length === 1) valid.push(matches[0].n);
    }
    return { ...row, anchor_turns: valid };
  }
  const checkedJudgments = judgments.map(row => checkAnchors(row, row.source_quote));
  // A bearer share grants this meeting only, not an earlier or later meeting's question evidence.
  const scopedQuestions = excerptAccess === 'share' ? questions.filter(row => questionAnchorMeeting(row) === meetingId) : questions;
  const reviewed = meetingQuestionEvidence(scopedQuestions, meetingId, turns);
  const checkedAlternatives = counterfactuals.map(row => checkAnchors(row));
  const sourceLines = turns && meeting.tension_reviews ? meeting.content.split(/\r\n?|\n/) : [];
  const checkedTensions = tensions.map(row => {
    if (!turns || row.meeting_id !== meetingId) return row;
    const saved = meeting.tension_reviews?.['axis/' + row.id];
    const review = saved ? reviewedTensionFields(row, row.stage_run ?? null, saved)?.source_review : undefined;
    if (!review) return row;
    const reviewedDisagreement = ['direct', 'channels', 'reported', 'documented'].includes(review.kind)
      && new Set(review.parties.filter(party => typeof party === 'string').map(party => party.trim()).filter(Boolean)).size >= 2;
    return { ...row, reviewedDisagreement, anchor_turns: review.kind === 'no_source' ? [] : tensionReviewAnchors(review, sourceLines, turns) };
  });
  const evidence = turns && collectTopicSourceEvidence(turns, meetingId, {
    decisions, commitments, assumptions, questions: reviewed.questions, risks, judgments: checkedJudgments,
  }, reviewed.followUps);
  const result = assembleTopicBriefs({
    sourceEvidenceByNode: evidence,
    targetKind: 'meeting',
    targetId: String(meeting.id),
    title: meeting.title ? String(meeting.title) : null,
    quoteHitRate,
    forceDegraded: aggregationFailed,
    decisions: decisions.map(row => checkAnchors(row)),
    commitments: commitments.map(row => checkAnchors(row)),
    assumptions: assumptions.map(row => checkAnchors(row)),
    questions: reviewed.questions.map(row => questionAnchorMeeting(row) === meetingId ? checkAnchors(row) : row),
    risks: risks.map(row => checkAnchors(row)),
    judgments: checkedJudgments,
    tensions: checkedTensions,
    counterfactuals: checkedAlternatives,
    relations,
    claims: claims.map(row => checkAnchors(row, row.source_quote)),
    stances: stanceRows.map(row => checkAnchors(row, row.source_quote)),
    agenda: agendaItems.length ? { items: agendaItems, members: agendaMembers } : null,
  });
  if (excerptAccess === 'share') for (const topic of result.topics) for (const q of topic.openQuestions) {
    if (q.lastRaisedMeetingId !== meetingId) delete q.lastRaisedMeetingId;
  }
  if (turns) {
    for (const topic of result.topics) {
      if (reviewed.followUps.size) addMeetingFollowUps(topic, meetingId, reviewed.followUps);
      topic.anchors = topic.anchors.filter(isSourceTurn);
    }
    const excerpts: Record<number, string> = {};
    const turnPreviews: Record<number, string> = {};
    for (const j of checkedJudgments) {
      const quote = j.source_quote?.trim();
      if (!quote) continue;
      for (const n of j.anchor_turns ?? []) {
        if (turns[n - 1]?.text.includes(quote)) {
          const excerpt = Array.from(quote).slice(0, 240).join('');
          if (!excerpts[n] || excerpt.length > excerpts[n].length) excerpts[n] = excerpt;
        }
      }
    }
    // The chips use Stage 0 turn numbers. A recording import can use different
    // turn numbers in the workbench transcript, particularly after a summary.
    // The topic aggregation above has already excluded other meetings' anchors.
    for (const topic of result.topics) {
      for (const n of topic.anchors) {
        turnPreviews[n] ??= Array.from(turns[n - 1].text).slice(0, 240).join('');
        excerpts[n] ??= turnPreviews[n];
      }
    }
    // An alternative is a paraphrase. Its source turn can include multiple
    // speakers and the judgment that led to the decision.
    const alternativeSourceTurns: Record<number, string> = {};
    for (const option of checkedAlternatives) {
      for (const n of option.anchor_turns ?? []) {
        const passage = turns[n - 1]?.text;
        if (passage) alternativeSourceTurns[n] = passage;
      }
    }
    if (Object.keys(alternativeSourceTurns).length) result.alternativeSourceTurns = alternativeSourceTurns;
    result.sourceExcerpts = excerpts;
    result.sourceTurnPreviews = turnPreviews;
  }
  return { ...result, aggregationComplete: !aggregationFailed };
}

export async function getScopeTopicBriefs(
  db: DatabaseAdapter,
  workspaceId: string | null,
  scopeIdOrSlug: string,
): Promise<TopicBriefsResult | null> {
  const isUuid = UUID_RE.test(scopeIdOrSlug);
  const sParams: unknown[] = workspaceId ? [scopeIdOrSlug, workspaceId] : [scopeIdOrSlug];
  const sRes = await db.query(
    `SELECT id::text AS id, name
       FROM mn_scopes
      WHERE ${isUuid ? 'id = $1::uuid' : 'slug = $1'}
        ${workspaceId ? `AND ${wsClause('workspace_id', 2)}` : ''}
      LIMIT 1`,
    sParams,
  );
  const scope = sRes.rows?.[0];
  if (!scope) return null;
  const scopeId = String(scope.id);

  const wsFilter = workspaceId ? `AND ${wsClause('v.workspace_id', 2)}` : '';
  const params: unknown[] = workspaceId ? [scopeId, workspaceId] : [scopeId];

  let aggregationFailed = false;
  const safeQuery = async <T>(sql: string, p: unknown[]): Promise<T[]> => {
    try {
      const r = await db.query(sql, p);
      return (r.rows ?? []) as T[];
    } catch {
      aggregationFailed = true;
      return [];
    }
  };

  const [decisions, commitments, assumptions, questions, risks, judgments, tensions, counterfactuals, relations, quoteHitRate] =
    await Promise.all([
      safeQuery<RawDecisionRow>(
        `SELECT v.id::text AS id, v.meeting_id::text AS meeting_id, v.title, v.rationale,
                v.proposer_person_id::text AS proposer_person_id, v.proposer_name,
                v.is_current, v.needs_review, v.review_reason, v.weakest_assumption_grade,
                v.source, v.created_at, v.updated_at, v.display_state, v.proposed_relation_count,
                d.anchor_turns,
                d.metadata->>'origin' AS origin, d.metadata->'summaryConflict' AS summary_conflict
           FROM v_decision_lineage v
           JOIN mn_decisions d ON d.id = v.id
          WHERE $1::uuid = ANY(v.scope_ids) ${wsFilter}
          ORDER BY v.updated_at DESC NULLS LAST
          LIMIT 120`,
        params,
      ),
      safeQuery<RawCommitmentRow>(
        `SELECT v.id::text AS id, v.meeting_id::text AS meeting_id, v.person_id::text AS person_id,
                v.owner_name, v.raw_name, v.text, v.state, v.progress, v.due_at, v.overdue_days,
                v.unowned, v.source, v.created_at, v.updated_at, v.display_state, v.proposed_relation_count,
                c.anchor_turns,
                CASE WHEN c.evidence_refs @> '[{"source":"summary"}]'::jsonb THEN 'summary' END AS origin,
                CASE WHEN jsonb_typeof(c.evidence_refs) = 'array' THEN (SELECT jsonb_build_object('quote', e->>'quote', 'note', e->>'note')
                   FROM jsonb_array_elements(c.evidence_refs) e WHERE e->>'source' = 'summary_conflict' LIMIT 1) END AS summary_conflict
           FROM v_commitment_ledger v
           JOIN mn_commitments c ON c.id = v.id
          WHERE $1::uuid = ANY(v.scope_ids) ${wsFilter}
          ORDER BY v.updated_at DESC NULLS LAST
          LIMIT 150`,
        params,
      ),
      safeQuery<RawAssumptionRow>(
        `SELECT v.id::text AS id, v.meeting_id::text AS meeting_id, v.text, v.grade, v.state,
                v.affected_decisions, v.source, v.created_at, v.updated_at, v.display_state,
                v.proposed_relation_count, a.anchor_turns,
                a.metadata->>'origin' AS origin, a.metadata->'summaryConflict' AS summary_conflict
           FROM v_assumption_status v
           JOIN mn_assumptions a ON a.id = v.id
          WHERE $1::uuid = ANY(v.scope_ids) ${wsFilter}
          LIMIT 120`,
        params,
      ),
      safeQuery<RawQuestionRow>(
        `SELECT v.id::text AS id, v.first_meeting::text AS first_meeting, v.last_meeting::text AS last_meeting,
                v.text, v.status, v.times_raised, v.owner_person_id::text AS owner_person_id,
                v.owner_name, v.source, v.created_at, v.updated_at, v.display_state,
                v.proposed_relation_count, q.anchor_turns, qr.scope_id::text AS anchor_run_meeting,
                q.metadata->>'origin' AS origin, q.metadata->'summaryConflict' AS summary_conflict
           FROM v_question_ledger v
           JOIN mn_open_questions q ON q.id = v.id
           ${questionRunJoin}
          WHERE $1::uuid = ANY(v.scope_ids) ${wsFilter}
          LIMIT 120`,
        params,
      ),
      safeQuery<RawRiskRow>(
        `SELECT v.id::text AS id, v.first_meeting, v.text, v.severity, v.heat, v.trend,
                v.has_action, v.source, v.created_at, v.updated_at, v.display_state,
                v.proposed_relation_count, r.anchor_turns,
                r.metadata->>'origin' AS origin, r.metadata->'summaryConflict' AS summary_conflict
           FROM v_risk_heat v
           JOIN mn_risks r ON r.id = v.id
          WHERE $1::uuid = ANY(v.scope_ids) ${wsFilter}
          LIMIT 120`,
        params,
      ),
      safeQuery<RawJudgmentRow>(
        `SELECT v.id::text AS id, v.abstracted_from_meeting_id::text AS abstracted_from_meeting_id,
                v.author_person_id::text AS author_person_id, p.canonical_name AS author_name,
                v.text, v.domain, v.source, v.created_at, v.updated_at, v.display_state,
                v.proposed_relation_count, j.anchor_turns
           FROM v_judgment_reuse v
           JOIN mn_judgments j ON j.id = v.id
           LEFT JOIN mn_people p ON p.id = v.author_person_id
          WHERE $1::uuid = ANY(v.scope_ids) ${wsFilter}
          LIMIT 100`,
        params,
      ),
      safeQuery<RawTensionRow>(
        `SELECT t.id::text AS id, t.meeting_id, t.topic, t.summary, t.intensity,
                t.between_ids, t.source, t.computed_at AS updated_at, t.moments,
                ARRAY(
                  SELECT mp.canonical_name
                    FROM unnest(t.between_ids) WITH ORDINALITY AS party(person_id, ord)
                    LEFT JOIN mn_people mp ON mp.id = party.person_id
                   ORDER BY party.ord
                ) AS between_names
           FROM mn_tensions t
          WHERE (t.scope_id = $1::uuid OR t.meeting_id::text IN (SELECT meeting_id::text FROM mn_scope_members WHERE scope_id = $1::uuid))
            ${workspaceId ? `AND ${wsClause('t.workspace_id', 2)}` : ''}
          LIMIT 80`,
        params,
      ),
      safeQuery<RawCounterfactualRow>(
        `SELECT cf.id::text AS id, cf.meeting_id::text AS meeting_id, cf.rejected_path,
                cf.rejected_at_decision_id::text AS rejected_at_decision_id,
                cf.rejected_by_person_id::text AS rejected_by_person_id,
                p.canonical_name AS rejected_by_name, cf.anchor_turns, cf.source, cf.updated_at
           FROM mn_counterfactuals cf
           LEFT JOIN mn_people p ON p.id = cf.rejected_by_person_id
          WHERE cf.node_status = 'active'
            AND cf.meeting_id IN (SELECT meeting_id FROM mn_scope_members WHERE scope_id = $1::uuid)
            ${workspaceId ? `AND ${wsClause('cf.workspace_id', 2)}` : ''}
          LIMIT 80`,
        params,
      ),
      safeQuery<RawRelationRow>(
        `SELECT r.id::text AS id, r.src_type, r.src_id::text AS src_id,
                r.dst_type, r.dst_id::text AS dst_id, r.rel, r.status,
                ce.canonical_name AS entity_name
           FROM mn_relations r
           LEFT JOIN content_entities ce
             ON r.dst_type IN ('content.entity', 'ce.entity') AND ce.id = r.dst_id
          WHERE r.meeting_id IN (SELECT meeting_id FROM mn_scope_members WHERE scope_id = $1::uuid)
            AND r.status IN ('active', 'proposed')
            ${workspaceId ? `AND ${wsClause('r.workspace_id', 2)}` : ''}
          LIMIT 500`,
        params,
      ),
      fetchQuoteHitRate(db, workspaceId, 'scope', scopeId, () => { aggregationFailed = true; }),
    ]);

  return assembleTopicBriefs({
    targetKind: 'scope',
    targetId: scopeId,
    title: scope.name ? String(scope.name) : null,
    quoteHitRate,
    forceDegraded: aggregationFailed,
    decisions,
    commitments,
    assumptions,
    questions,
    risks,
    judgments,
    tensions,
    counterfactuals,
    relations,
  });
}
