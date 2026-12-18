import { stagedOwnerFilter } from './runOwner.js';
import { titleProtected, topicTitleIssue } from '../../titles/summaryTitle.js';
import { titleNames } from '../../titles/stagedTitle.js';
import type { DatabaseAdapter } from '../../types.js';
import { getMeetingTopicBriefs } from '../../l3/topicBriefService.js';
import { readConfirmedMeetingPeople, readMeetingPersonNames, readMeetingTensions } from '../../l3/meetingViewRows.js';
import { identifiableName, makeLaneResolver, type ReviewedName } from '../../review/participantLane.js';
import { sourceLabelIndex } from '../../parse/speakerLabels.js';
import { attendanceHeaderSql, readAttendanceNote } from '../../parse/attendanceNote.js';
import { hasAttendanceEvidence, type Stage0Result } from './stage0.js';
import { validateBeliefEvidence, validateSideQuotes, type AbsenceReview, type Stage3Result } from './stage3.js';
import { normalizeQuoteText } from './stage4.js';
import type { Stage5Result } from './stage5.js';

type Axis = 'title' | 'participants' | 'topics' | 'tensions' | 'beliefs';
import {audit,extract} from './attendance.js';
const qualityGateVersion = 'staged-quality@v5';
type CheckState = 'passed' | 'needs_review' | 'not_observed' | 'insufficient_source' | 'read_error' | 'skipped';
interface Check { state: CheckState; reasons: string[]; counts: Record<string, number>; turns: number[] }
export interface QualityGateInput {
  source?: string;
  runId: string;
  meetingId: string;
  workspaceId: string | null;
  sourceHash: string;
  stage0: Stage0Result;
  stage3: Pick<Stage3Result, 'stats' | 'issues'> | null;
  writeStatus: Stage5Result['stats']['analysis'] | 'disabled';
}
export interface QualityGateResult {
  version: typeof qualityGateVersion;
  runId: string;
  meetingId: string;
  workspaceId: string | null;
  sourceHash: string;
  pageVersion: string | null;
  checkedAt: string;
  level: 'ok' | 'review' | 'error' | 'skipped' | 'source_limited';
  checks: Record<Axis, Check>;
  repair: NonNullable<Stage3Result['stats']['evidenceRepair']> | null;
}

const list = (v: unknown): any[] => Array.isArray(v) ? v : [];
const str = (v: unknown): string => typeof v === 'string' ? v.trim() : '';
function check(state: CheckState, reasons: string[] = [], counts: Record<string, number> = {}, turns: number[] = []): Check {
  return { state, reasons: [...new Set(reasons)], counts, turns: [...new Set(turns)].sort((a, b) => a - b) };
}
function all(state: CheckState, reason: string): Record<Axis, Check> {
  return { title: check(state, [reason]), participants: check(state, [reason]), topics: check(state, [reason]), tensions: check(state, [reason]), beliefs: check(state, [reason]) };
}
function absence(input: QualityGateInput, axis: 'belief' | 'tension', reason: string, counts: Record<string, number>): Check {
  const stats = input.stage3?.stats;
  const review: AbsenceReview | undefined = stats?.evidenceReview?.[axis];
  const branch = axis === 'belief' ? 'people' : 'tension';
  if (!stats?.okBranches.includes(branch)) return check('needs_review', [reason, 'branch_unavailable'], counts);
  if (stats.transcriptTruncated) return check('needs_review', [reason, 'partial_transcript'], counts);
  if (!review?.turns.length) return check('needs_review', [reason, 'source_review_missing'], counts);
  return check(review.finding, [reason], counts, review.turns);
}
type Person = { id: string; name: string; role: string; rawLabel?: string };
type Confirmed = Awaited<ReturnType<typeof readConfirmedMeetingPeople>>;
function rosterData(raw: unknown, confirmed: Confirmed, names: Record<string, string>, rejected: Array<{raw_label: string}>) {
  const participants: Person[] = list(raw).map(p => ({
    id: str(p?.id), name: typeof p === 'string' ? p : str(p?.name), role: str(p?.role), rawLabel: str(p?.rawLabel),
  }));
  const reviews: Record<string, ReviewedName> = Object.create(null);
  for (const p of confirmed) reviews[p.raw_label] = { reviewed: true, canonicalName: p.name, confirmedId: p.id };
  for (const p of rejected) reviews[p.raw_label] = { reviewed: false, canonicalName: null, rejected: true };
  return { participants, reviews, resolve: makeLaneResolver(participants, names, reviews) };
}
type Roster = ReturnType<typeof rosterData>;
function participantCheck(input: QualityGateInput, roster: Roster, confirmed: Confirmed, attendanceHeader?: string) {
  const { participants, reviews, resolve } = roster;
  const seenNames = new Set<string>(), seenIds = new Set<string>();
  let ambiguous = 0, duplicates = 0, unsupported = 0;
  const proof = new Set(extract(input.source??"").map(e=>e.name));
  const inSource = (label: string) => proof.has(label)||hasAttendanceEvidence(input.stage0, label);
  for (const p of participants) {
    const review = reviews[p.name];
    const name = identifiableName(review?.canonicalName || p.name);
    const role = identifiableName(p.role);
    const confirmedPerson = confirmed.some(c => c.id === p.id && (c.name === p.name || c.raw_label === p.name));
    if (!name && !(role && inSource(role))) ambiguous++;
    else if (review?.rejected || (!review?.reviewed && !confirmedPerson && !inSource(name) && !inSource(role))) unsupported++;
    if ((name && seenNames.has(name)) || (p.id && seenIds.has(p.id))) duplicates++;
    if (name) seenNames.add(name);
    if (p.id) seenIds.add(p.id);
  }
  const missedBindings = confirmed.filter(c => !participants.some(p => p.id === c.id || p.name === c.raw_label || p.name === c.name)).length;
  const conflicts = participants.filter(p => reviews[p.name]?.confirmedId && p.id &&
    (confirmed.some(c => c.id === p.id) || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(p.id)) &&
    p.id !== reviews[p.name].confirmedId).length;
  const missingSpeakers = input.stage0.speakers.filter(s => s.personId && !resolve(s.personId) && !resolve(s.label)).length;
  const reasons = [...audit(input.source??'',participants,input.stage0.speakers), !participants.length && 'empty_roster', !participants.length && readAttendanceNote(attendanceHeader) && 'partial_roster_described_in_source',
    ambiguous && 'unclear_participant', unsupported && 'participant_unverified',
    duplicates && 'duplicate_participant', missedBindings && 'confirmed_person_missing', conflicts && 'binding_conflict', missingSpeakers && 'speaker_unmapped'].filter(Boolean) as string[];
  return check(reasons.length ? 'needs_review' : 'passed', reasons, { displayed: participants.length, ambiguous, unsupported, duplicates, missedBindings, conflicts, missingSpeakers });
}

async function topicCheck(db: DatabaseAdapter, input: QualityGateInput): Promise<Check> {
  const view = await getMeetingTopicBriefs(db, input.workspaceId, input.meetingId);
  if (!view || !view.aggregationComplete) return check('read_error', [!view ? 'topic_view_unavailable' : 'topic_aggregation_failed'], { partialTopics: view?.topics.length ?? 0 });
  const readable = view.topics.filter(t => str(t.title) && !/^议题\s*#\d+$/.test(t.title) && (t.hasTension || t.anchors.length || t.decisions.length || t.openQuestions.length || t.risks.length ||
    t.backgroundFacts.length || t.stances.some(s => s.positions.length || s.claims.length || s.concerns.length || s.rejectedAlternatives?.length || s.openQuestions.length || s.progress.length)));
  const reasons = !view.topics.length ? ['empty_topics'] : readable.length < view.topics.length ? ['topic_without_nodes'] : [];
  if (view.meta.display_state === 'degraded') {
    reasons.push('topic_view_degraded');
    if (view.meta.source === 'mixed') reasons.push('topic_mixed_sources_degraded');
    if (view.meta.quote_hit_rate != null && view.meta.quote_hit_rate < 0.7) reasons.push('topic_low_quote_hit_rate');
  }
  return check(reasons.length ? 'needs_review' : 'passed', reasons, { topics: view.topics.length, withNodes: readable.length });
}
function sourcePerson(ref: string, roster: Roster, input: QualityGateInput, names: Record<string, string>) {
  const person = input.stage0.people.find(p => p.id === ref);
  const lane = roster.resolve(ref);
  const participant = roster.participants.find(p => p.id === lane);
  const raw = participant?.name;
  const label = participant?.rawLabel;
  const speaker = label && input.stage0.speakers.find(s => s.label === label);
  if (speaker && roster.resolve(speaker.label) === lane && (!speaker.personId || speaker.personId === lane || speaker.personId === person?.id)) {
    return { refId: speaker.personRef, name: speaker.label };
  }
  return { refId: person?.ref ?? null, name: person?.name || (raw && roster.reviews[raw]?.canonicalName) || names[ref] || raw || ref };
}
function tensionCheck(input: QualityGateInput, analysis: any, rows: any[], roster: Roster, names: Record<string, string>): Check {
  const cards = list(analysis.tension);
  const counts = { cards: cards.length, axisRows: rows.length, singleSided: 0, noAttributedPosition: 0, unsupported: 0, inferred: 0, reported: 0, unmapped: 0, absentFromView: 0 };
  if (!cards.length && !rows.length) return absence(input, 'tension', 'empty_tensions', counts);
  const turns: number[] = [], reasons: string[] = [];
  const sourceLabel = sourceLabelIndex(input.stage0.speakers.map(s => s.label));
  const party = (ref: string) => {
    if (typeof ref !== 'string' || !ref) return;
    const lane = roster.resolve(ref);
    const raw = roster.participants.find(p => p.id === lane)?.name ?? names[ref] ?? ref;
    const label = sourceLabel(raw);
    return roster.reviews[raw]?.confirmedId || (label && roster.reviews[label]?.confirmedId) || label || lane;
  };
  if (cards.some(t => list(t.moments).some(m => typeof m === 'string' && m.includes('[object Object]')))) reasons.push('invalid_moment_format');
  function inspect(between: string[], moments: any[], evidence: any[], inferred: boolean, conflict: unknown) {
    const parties = new Set(between.map(party).filter(Boolean));
    if (parties.size < 2) counts.unmapped++;
    if (inferred) counts.inferred++;
    if (!str(conflict)) reasons.push('conflict_unverified');
    const covered = new Map<string, Set<string>>();
    for (const e of evidence) {
      const who = str(e?.who);
      const lane = party(who);
      if (!lane || !parties.has(lane) || !str(e.quote)) continue;
      // The quote must be on the card, not just present in a detached extraction field.
      const displayed = moments.some(m => {
        if (typeof m !== 'string') return str(m?.quote || m?.text) === e.quote && party(str(m?.who)) === lane && !!m?.reported === !!e.reported;
        const match = /^([^：:]+)[：:]\s*(转述[：:]\s*)?(.*)$/u.exec(m);
        return match && party(match[1].trim()) === lane && !!match[2] === !!e.reported && normalizeQuoteText(match[3]) === normalizeQuoteText(e.quote);
      });
      if (!displayed) continue;
      const [q] = validateSideQuotes([{ ...e, side: sourcePerson(who, roster, input, names) }], [], input.stage0, { checked: 0, matched: 0 });
      if (!q?.turn || !!q.reported !== !!e.reported || !q.stance) continue;
      const stances = covered.get(lane) ?? new Set<string>();
      stances.add(normalizeQuoteText(q.stance));
      covered.set(lane, stances);
      turns.push(q.turn);
      if (q.reported) counts.reported++;
    }
    if (!covered.size) counts.noAttributedPosition++;
    else if (covered.size === 1) counts.singleSided++;
    else if (![...covered].some(([a, as]) => [...covered].some(([b, bs]) => a !== b && [...as].some(x => [...bs].some(y => x !== y))))) counts.unsupported++;
  }
  for (const t of cards) {
    const row = rows.find(r => str(r.topic) === str(t.topic));
    if (!row) counts.absentFromView++;
    inspect(list(t.between), list(t.moments), list(t.positions ?? row?.moments), t.evidence === 'inferred', t.conflict);
  }
  for (const row of rows) {
    // A and B can display different data, so verify every persisted axis row too.
    const moments = list(row.display_moments ?? row.moments);
    inspect(list(row.display_between ?? row.between_ids), moments, moments, row.evidence === 'inferred', row.conflict);
    if (!cards.some(t => str(t.topic) === str(row.topic))) counts.absentFromView++;
  }
  if (counts.singleSided || counts.noAttributedPosition) reasons.push('opposing_position_unverified');
  if (counts.unsupported) reasons.push('positions_indistinguishable');
  if (counts.unmapped) reasons.push('tension_person_unmapped');
  if (counts.absentFromView) reasons.push('tension_view_mismatch');
  if (counts.inferred) reasons.push('inferred_tension');
  return check(reasons.length ? 'needs_review' : 'passed', reasons, counts, turns);
}
function beliefCheck(input: QualityGateInput, a: any, roster: Roster, names: Record<string, string>): Check {
  const updates = list(a.newCognition);
  const eventRefs = [...list(a.crossView).map(e => e.claimBy), ...list(a.tension).flatMap(e => list(e.between).slice(0, 2)),
    ...list(a.consensus).filter(e => e.kind === 'consensus').flatMap(e => list(e.supportedBy).slice(0, 2)), ...updates.map(e => e.who)];
  const lanes = new Set(eventRefs.map(roster.resolve).filter(Boolean));
  const counts = { lanes: roster.participants.filter(p => p.id).length, lanesWithEvents: lanes.size, visibleEvents: eventRefs.filter(roster.resolve).length,
    updates: updates.length, supportedChanges: 0, unsupportedCandidates: 0, unmapped: eventRefs.filter(r => !roster.resolve(r)).length };
  const turns: number[] = [], reasons: string[] = [];
  for (const n of updates) {
    const ref = str(n.who);
    const evidence = validateBeliefEvidence(n.evidence, sourcePerson(ref, roster, input, names), input.stage0, n);
    const marked = evidence && ['before', 'after'].every(k => !!n.evidence?.[k]?.reported === !!evidence[k as 'before'|'after'].reported);
    if (!marked || !roster.resolve(ref) || !str(n.before) || !str(n.after) || !str(n.trigger) || normalizeQuoteText(n.before) === normalizeQuoteText(n.after) || !evidence) continue;
    counts.supportedChanges++;
    turns.push(...Object.values(evidence).map(e => e.turn));
  }
  if (input.stage3?.stats.unverifiedBeliefClaims) {
    counts.unsupportedCandidates = input.stage3.stats.unverifiedBeliefClaims;
    reasons.push('change_evidence_incomplete');
  }
  if (counts.unmapped) reasons.push('event_person_unmapped');
  if (counts.supportedChanges < updates.length) reasons.push('change_evidence_incomplete');
  if (!counts.lanes) reasons.push('no_person_lanes');
  if (reasons.length) return check('needs_review', reasons, counts, turns);
  if (!updates.length) return absence(input, 'belief', counts.visibleEvents ? 'events_without_change' : 'no_visible_events', counts);
  return check('passed', [], counts, turns);
}

async function readCheck(fn: () => Promise<Check>): Promise<Check> {
  try { return await fn(); } catch { return check('read_error', ['view_read_failed']); }
}
export async function checkMeetingQuality(db: DatabaseAdapter, input: QualityGateInput): Promise<QualityGateResult> {
  const result: QualityGateResult = { version: qualityGateVersion, runId: input.runId, meetingId: input.meetingId, workspaceId: input.workspaceId,
    sourceHash: input.sourceHash, pageVersion: null, checkedAt: new Date().toISOString(), level: 'error', checks: all('read_error', 'asset_read_failed'),
    repair: input.stage3?.stats.evidenceRepair ?? null };
  if (input.writeStatus !== 'written') {
    const skipped = input.writeStatus === 'disabled' || input.writeStatus === 'skipped-manual';
    result.level = skipped ? 'skipped' : 'error';
    result.checks = all(skipped ? 'skipped' : 'read_error', input.writeStatus);
    return result;
  }
  try {
    const r = await db.query(
      `SELECT title, jsonb_build_object('titleSource',metadata->'titleSource','titleLocked',metadata->'titleLocked','manualTitle',metadata->'manualTitle') AS title_meta,
              metadata->'analysis' AS analysis, metadata->'participants' AS participants, ${attendanceHeaderSql} AS attendance_header,
              md5(jsonb_build_array(title, metadata->'analysis', metadata->'participants')::text) AS version,
              encode(sha256(convert_to(content, 'UTF8')), 'hex') AS source_hash
         FROM assets WHERE id = $1 AND workspace_id IS NOT DISTINCT FROM $2::uuid`, [input.meetingId, input.workspaceId]);
    const asset = r.rows[0];
    if (!asset || asset.source_hash !== input.sourceHash || asset.analysis?._generated?.runId !== input.runId || asset.analysis?.manualOverride) {
      result.checks = all('read_error', asset ? 'source_or_analysis_changed' : 'asset_unavailable');
      return result;
    }
    result.pageVersion = asset.version;
    const [persons, names, rejected] = await Promise.allSettled([readConfirmedMeetingPeople(db, input.meetingId), readMeetingPersonNames(db, input.meetingId),
      db.query('SELECT raw_label FROM mn_meeting_participants WHERE meeting_id=$1 AND status=\'rejected\'', [input.meetingId])]);
    const [topics, other] = await Promise.all([readCheck(() => topicCheck(db, input)), (async () => {
      if (persons.status !== 'fulfilled' || names.status !== 'fulfilled' || rejected.status !== 'fulfilled') return all('read_error', 'participant_view_unavailable');
      const roster = rosterData(asset.participants, persons.value, names.value, rejected.value.rows);
      const tensions = await readCheck(async () => tensionCheck(input, asset.analysis, await readMeetingTensions(db, input.meetingId), roster, names.value));
      return { participants: participantCheck(input, roster, persons.value, asset.attendance_header), beliefs: beliefCheck(input, asset.analysis, roster, names.value), tensions };
    })()] as const);
    const titleIssue = topicTitleIssue(str(asset.title), titleNames(input.stage0));
    const title = titleIssue ? check('needs_review', [titleProtected(asset.title_meta) ? 'generic_manual_title' : 'title_missing_topic', titleIssue]) : check('passed');
    result.checks = { ...other, topics, title };
    const states = Object.values(result.checks).map(c => c.state);
    result.level = states.includes('read_error') ? 'error' : states.includes('needs_review') ? 'review' : states.includes('insufficient_source') ? 'source_limited' : 'ok';
  } catch { /* Check failures retain the explicit read_error receipt. */ }
  return result;
}

/** Stamp only the initiating run. Recheck source and visible page together at the write boundary. */
export async function persistQualityGate(db: DatabaseAdapter, result: QualityGateResult): Promise<boolean> {
  const owner = stagedOwnerFilter(7);
  const sql = `UPDATE mn_runs AS r SET metadata = COALESCE(r.metadata, '{}'::jsonb) || jsonb_build_object('qualityGate', $2::jsonb)
    WHERE r.id = $1::uuid ${owner.sql} AND r.scope_kind = 'meeting' AND r.scope_id = $3::uuid
      AND EXISTS (SELECT 1 FROM assets a WHERE a.id = $3::text AND a.workspace_id IS NOT DISTINCT FROM $4::uuid
        AND (r.workspace_id IS NOT DISTINCT FROM a.workspace_id OR EXISTS (SELECT 1 FROM workspaces w WHERE w.id = a.workspace_id AND w.is_shared))
        AND ($5::text IS NULL OR (a.metadata #>> '{analysis,_generated,runId}' = $1::text
          AND md5(jsonb_build_array(a.title, a.metadata->'analysis', a.metadata->'participants')::text) = $5
          AND encode(sha256(convert_to(a.content, 'UTF8')), 'hex') = $6)))
    RETURNING r.id`;
  const save = () => db.query(sql, [result.runId, JSON.stringify(result), result.meetingId, result.workspaceId, result.pageVersion, result.sourceHash, ...owner.args]);
  if ((await save()).rows.length) return true;
  if (!result.pageVersion) return false;
  result.pageVersion = null;
  result.checks = all('read_error', 'source_or_analysis_changed');
  result.level = 'error';
  return (await save()).rows.length === 1;
}

export function gateSummaryLine(report: QualityGateResult): string {
  return Object.entries(report.checks).map(([axis, c]) => `${axis}=${c.state}`).join(' ');
}
