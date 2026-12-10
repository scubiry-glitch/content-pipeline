import type { Stage0Turn } from '../runs/staged/stage0.js';
import type { RawQuestionRow, TopicBrief } from './topicTypes.js';

type Evidence = { turn: number; quote: string };
export interface MeetingQuestionRow extends RawQuestionRow {
  reviewed_status?: string | null;
  reviewed_disposition?: string | null;
  reviewed_evidence?: unknown;
}

// An archived review belongs to one automatically extracted edge and one version
// of the secondary meeting. Older imports can have chronology but no such edge.
export const meetingRaiseReviewJoin = `LEFT JOIN LATERAL (
  SELECT r.status, r.attrs #>> '{archiveSourceComparison,disposition}' AS disposition, r.evidence
    FROM mn_relations r
    JOIN assets later_asset ON later_asset.id = r.meeting_id::text AND later_asset.workspace_id = r.workspace_id
   WHERE r.workspace_id = q.workspace_id AND r.src_type = 'mn.meeting' AND r.src_id = q.last_raised_meeting_id
     AND r.meeting_id = r.src_id AND r.meeting_id::text = $1 AND r.dst_type = 'mn.question' AND r.dst_id = q.id
     AND q.first_raised_meeting_id <> r.meeting_id AND r.rel = 're_raises'
     AND r.created_by IN ('llm','rule') AND NOT (r.attrs ? 'review')
     AND r.attrs ? 'archiveSourceComparison'
     AND r.attrs #>> '{archiveSourceComparison,canonical}' = q.first_raised_meeting_id::text
     AND r.attrs #>> '{archiveSourceComparison,sourceHash}' = encode(sha256(convert_to(COALESCE(later_asset.content,''),'UTF8')),'hex')
     AND r.attrs #>> '{archiveSourceComparison,analysisHash}' = encode(sha256(convert_to(COALESCE((later_asset.metadata->'analysis')::text,''),'UTF8')),'hex')
) raise_review ON true`;

export function meetingQuestionEvidence(rows: MeetingQuestionRow[], meetingId: string, turns?: Stage0Turn[]) {
  const followUps = new Map<string, Evidence[]>();
  const questions = rows.filter(row => {
    if (row.last_meeting !== meetingId || row.first_meeting === meetingId) return true;
    if (row.reviewed_status === 'retracted' && (row.reviewed_disposition === 'wrong' || row.reviewed_disposition === 'context')) return false;
    if (turns && row.reviewed_status === 'active' && row.reviewed_disposition === 'followup' && Array.isArray(row.reviewed_evidence)) {
      const evidence: Evidence[] = [];
      for (const item of row.reviewed_evidence) {
        const quote = typeof item?.quote === 'string' ? item.quote.trim() : '';
        const turn = Number.isSafeInteger(item?.turn) ? turns[item.turn - 1] : undefined;
        if (turn && turn.n === item.turn && quote.length >= 6 && turn.text.includes(quote) && !evidence.some(e => e.turn === turn.n)) {
          evidence.push({turn: turn.n, quote: Array.from(quote).slice(0, 240).join('')});
        }
      }
      if (evidence.length) followUps.set(row.id, evidence);
    }
    return true;
  });
  return { questions, followUps };
}

export function addMeetingFollowUps(topic: TopicBrief, meetingId: string, followUps: Map<string, Evidence[]>) {
  const anchors = new Set(topic.anchors);
  for (const question of topic.openQuestions) {
    const evidence = followUps.get(question.id);
    if (evidence) {
      question.followUp = { meetingId, evidence };
      for (const item of evidence) anchors.add(item.turn);
    }
  }
  topic.anchors = [...anchors].sort((a, b) => a - b);
}
