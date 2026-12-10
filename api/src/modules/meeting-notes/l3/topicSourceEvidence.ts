import type { Stage0Turn } from '../runs/staged/stage0.js';
import { questionAnchorMeeting } from './topicCluster.js';
import type { TopicAssemblyInput, TopicSourceExcerpt } from './topicTypes.js';

type EvidenceRows = Pick<TopicAssemblyInput, 'decisions' | 'assumptions' | 'questions' | 'commitments' | 'risks' | 'judgments'>;

// A turn can cover several unrelated subjects. An exact text match must also
// belong to the node and the meeting that supplied the turn number.
export function collectTopicSourceEvidence(
  turns: Stage0Turn[],
  meetingId: string,
  rows: EvidenceRows,
  followUps: Map<string, Array<{ turn: number; quote: string }>>,
): Map<string, TopicSourceExcerpt[]> {
  const byNode = new Map<string, TopicSourceExcerpt[]>();
  function add(node: string, anchors: number[] | null | undefined, raw: unknown) {
    if (typeof raw !== 'string' || !anchors?.length) return;
    const quote = raw.trim();
    const characters = Array.from(quote);
    if (characters.length < 6) return;
    const excerpt = characters.slice(0, 240).join('');
    for (const turn of anchors) {
      const passage = turns[turn - 1];
      if (passage?.n !== turn || !passage.text.includes(quote)) continue;
      const evidence = byNode.get(node) ?? [];
      if (!evidence.some(e => e.turn === turn && e.quote === excerpt)) {
        evidence.push({node, turn, quote: excerpt});
        byNode.set(node, evidence);
      }
    }
  }
  for (const row of rows.decisions) {
    if (row.meeting_id === meetingId) add('decision:' + row.id, row.anchor_turns, row.source_quote);
  }
  for (const row of rows.assumptions) {
    if (row.meeting_id === meetingId) add('assumption:' + row.id, row.anchor_turns, row.source_quote);
  }
  for (const row of rows.judgments) {
    if (row.abstracted_from_meeting_id === meetingId) add('judgment:' + row.id, row.anchor_turns, row.source_quote);
  }
  for (const row of rows.risks) {
    if (row.first_meeting === meetingId) add('risk:' + row.id, row.anchor_turns, row.source_quote);
  }
  for (const row of rows.questions) {
    if (questionAnchorMeeting(row) === meetingId) add('question:' + row.id, row.anchor_turns, row.source_quote);
  }
  for (const [id, evidence] of followUps) {
    for (const ref of evidence) add('question:' + id, [ref.turn], ref.quote);
  }
  for (const row of rows.commitments) {
    if (row.meeting_id !== meetingId || !Array.isArray(row.evidence_refs)) continue;
    for (const ref of row.evidence_refs) {
      if (ref && row.anchor_turns?.includes(ref.turn)) add('commitment:' + row.id, [ref.turn], ref.quote);
    }
  }
  return byNode;
}
