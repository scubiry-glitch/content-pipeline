// axes/knowledge/consensusTrackComputer.ts — 共识/分歧轨迹
//
// ADR-005 G3.5：按议题分别计算（旧实现所有议题共用同一个“发言人占比”分数）。
//   议题 = 本场提起过的未决问题 + 本场决策 + 本场张力（相似度 ≥0.85 视为同一议题）；
//   每个议题的信号：相关张力（强度、参与人）、议题上的异常沉默、对应决策
//   （议题本身是决策 / resolves 边 / 文本相近）以及决策上的 contested_by 边。
//   打分规则见 l3/knowledgeDerivations.ts#scoreTopicConsensus。
//
// 输入：args.meetingId 必填
// 输出：写入 mn_consensus_tracks（1 行 / 议题）；重跑先删本会议旧行（G0.2）

import { emptyResult, type ComputeArgs, type ComputeResult, normalizeScopeIdForPersist } from '../_shared.js';
import type { MeetingNotesDeps } from '../../types.js';
import { textSimilarity } from '../../runs/nodeIdentity.js';
import {
  scoreTopicConsensus,
  type ConsensusDecision,
  type ConsensusSilence,
  type ConsensusTension,
} from '../../l3/knowledgeDerivations.js';

const MAX_TOPICS = 30;
const SAME_TOPIC = 0.85;

interface TopicCandidate {
  topic: string;
  kind: 'question' | 'decision' | 'tension';
  id: string;
}

export async function computeConsensusTrack(
  deps: MeetingNotesDeps,
  args: ComputeArgs,
): Promise<ComputeResult> {
  const out = emptyResult('consensus_track');
  if (!args.meetingId) return out;
  const meetingId = args.meetingId;
  const scopeId = normalizeScopeIdForPersist(args);

  // 重跑幂等（ADR-005 G0.2）：先删本会议在同一 scope 下的旧行再插入
  await deps.db.query(
    `DELETE FROM mn_consensus_tracks
      WHERE meeting_id = $1
        AND COALESCE(scope_id::text, '') = COALESCE($2::text, '')`,
    [meetingId, scopeId],
  );

  const qR = await deps.db.query(
    `SELECT id, text AS topic
       FROM mn_open_questions
      WHERE node_status = 'active'
        AND (first_raised_meeting_id = $1::uuid
             OR last_raised_meeting_id = $1::uuid
             OR COALESCE(metadata->'raised_meeting_ids', '[]'::jsonb) @> to_jsonb($1::text))
      ORDER BY created_at
      LIMIT ${MAX_TOPICS}`,
    [meetingId],
  );
  const dR = await deps.db.query(
    `SELECT id, title
       FROM mn_decisions
      WHERE meeting_id = $1::uuid AND node_status = 'active'
      ORDER BY created_at`,
    [meetingId],
  );
  const tR = await deps.db.query(
    `SELECT id, topic, intensity, between_ids
       FROM mn_tensions
      WHERE meeting_id = $1::text`,
    [meetingId],
  );
  const sR = await deps.db.query(
    `SELECT person_id, topic_id, state
       FROM mn_silence_signals
      WHERE meeting_id = $1::uuid`,
    [meetingId],
  );

  const decisions: ConsensusDecision[] = dR.rows
    .map((r: any) => ({ id: String(r.id), title: String(r.title ?? '').trim() }))
    .filter((d: ConsensusDecision) => d.title);
  const tensions: ConsensusTension[] = tR.rows
    .map((r: any) => ({
      id: String(r.id),
      topic: String(r.topic ?? '').trim(),
      intensity: Number(r.intensity) || 0,
      personIds: Array.isArray(r.between_ids) ? r.between_ids.map(String) : [],
    }))
    .filter((t: ConsensusTension) => t.topic);
  const silences: ConsensusSilence[] = sR.rows.map((r: any) => ({
    personId: String(r.person_id ?? ''),
    topicId: String(r.topic_id ?? ''),
    state: String(r.state ?? ''),
  }));

  const questionIds = qR.rows.map((r: any) => String(r.id));
  const relR = await deps.db.query(
    `SELECT rel, src_id, dst_id
       FROM mn_relations
      WHERE status = 'active'
        AND ((rel = 'contested_by' AND meeting_id = $1::uuid)
             OR (rel = 'resolves' AND dst_type = 'mn.question' AND dst_id = ANY($2::uuid[])))`,
    [meetingId, questionIds],
  );
  const contested = new Set<string>();
  const resolvedBy = new Map<string, string[]>();
  for (const r of relR.rows as any[]) {
    if (r.rel === 'contested_by') contested.add(String(r.src_id));
    else if (r.rel === 'resolves') {
      const list = resolvedBy.get(String(r.dst_id)) ?? [];
      list.push(String(r.src_id));
      resolvedBy.set(String(r.dst_id), list);
    }
  }

  // 议题候选：问题 → 决策 → 张力；相似度 ≥0.85 的合并为同一议题
  const candidates: TopicCandidate[] = [
    ...qR.rows.map((r: any) => ({ topic: String(r.topic ?? '').trim(), kind: 'question' as const, id: String(r.id) })),
    ...decisions.map((d) => ({ topic: d.title, kind: 'decision' as const, id: d.id })),
    ...tensions.map((t) => ({ topic: t.topic, kind: 'tension' as const, id: t.id })),
  ];
  const topics: Array<TopicCandidate & { decisionIds: string[]; tensionIds: string[] }> = [];
  for (const c of candidates) {
    if (!c.topic) continue;
    const decisionIds = c.kind === 'decision' ? [c.id] : c.kind === 'question' ? resolvedBy.get(c.id) ?? [] : [];
    const tensionIds = c.kind === 'tension' ? [c.id] : [];
    const same = topics.find((t) => textSimilarity(t.topic, c.topic) >= SAME_TOPIC);
    if (same) {
      same.decisionIds.push(...decisionIds);
      same.tensionIds.push(...tensionIds);
      continue;
    }
    if (topics.length >= MAX_TOPICS) {
      out.skipped++;
      continue;
    }
    topics.push({ ...c, decisionIds: [...decisionIds], tensionIds: [...tensionIds] });
  }

  for (const t of topics) {
    const r = scoreTopicConsensus({
      topic: t.topic,
      topicDecisionIds: t.decisionIds,
      topicTensionIds: t.tensionIds,
      tensions,
      silences,
      decisions,
      contestedDecisionIds: contested,
    });
    await deps.db.query(
      `INSERT INTO mn_consensus_tracks
         (scope_id, topic, meeting_id, consensus_score, divergence_persons, dominant_view, evidence_refs)
       VALUES ($1::uuid, $2, $3, $4, $5::jsonb, $6, $7::jsonb)`,
      [
        scopeId,
        t.topic.slice(0, 200),
        meetingId,
        r.consensusScore,
        JSON.stringify(r.divergencePersons),
        r.dominantView,
        JSON.stringify([{ type: `mn.${t.kind}`, id: t.id, role: 'topic' }, ...r.evidenceRefs]),
      ],
    );
    out.created++;
  }
  return out;
}
