// longitudinal/beliefDriftComputer.ts — 信念漂移
//
// ADR-005 G3.5：立场值改用真实的节点 + 关系数据（旧实现用 generality_score*2-1 冒充立场值）。
//   点 = 本人提出的决策（proposer_person_id）/ 本人的判断（author_person_id），只取 active；
//   话题 = 本人节点按 L2 边 / about 主体 / 判断 domain 聚成的连通块；
//   立场 = 首点 +1，reaffirms / based_on … 同向，supersedes / invalidates … 翻转，无边沿用前值（低置信）；
//   同场本人参与张力 → 强度打折。规则见 l3/knowledgeDerivations.ts#buildBeliefSeries。
// 本 scope 下没有再产出的旧序列（多为旧占位值）会被清掉——这是派生缓存，可随时重算。

import type { MeetingNotesDeps } from '../types.js';
import { buildBeliefSeries, type BeliefNode, type BeliefRelation, type BeliefTension } from '../l3/knowledgeDerivations.js';

export class BeliefDriftComputer {
  constructor(private readonly deps: MeetingNotesDeps) {}

  /** 为一个 scope 下所有 (person × topic) 组合重算漂移序列。 */
  async recomputeForScope(scopeId: string, runId?: string | null): Promise<{ updated: number }> {
    const nodesR = await this.deps.db.query(
      `SELECT d.id, 'decision' AS kind, d.proposer_person_id AS person_id, d.meeting_id,
              m.meeting_date AS date, d.title AS text, d.confidence, NULL::text AS domain
         FROM mn_decisions d
         JOIN mn_scope_members sm ON sm.meeting_id = d.meeting_id AND sm.scope_id = $1
         LEFT JOIN v_mn_meeting m ON m.id = d.meeting_id::text
        WHERE d.node_status = 'active' AND d.proposer_person_id IS NOT NULL
       UNION ALL
       SELECT j.id, 'judgment' AS kind, j.author_person_id AS person_id, j.abstracted_from_meeting_id AS meeting_id,
              m.meeting_date AS date, j.text, NULL::numeric AS confidence, j.domain
         FROM mn_judgments j
         JOIN mn_scope_members sm ON sm.meeting_id = j.abstracted_from_meeting_id AND sm.scope_id = $1
         LEFT JOIN v_mn_meeting m ON m.id = j.abstracted_from_meeting_id::text
        WHERE j.node_status = 'active' AND j.author_person_id IS NOT NULL`,
      [scopeId],
    );
    const nodes: BeliefNode[] = nodesR.rows.map((r: any) => ({
      id: String(r.id),
      kind: r.kind === 'judgment' ? 'judgment' : 'decision',
      personId: String(r.person_id),
      meetingId: String(r.meeting_id),
      date: r.date ?? null,
      text: String(r.text ?? ''),
      confidence: r.confidence == null ? null : Number(r.confidence),
      domain: r.domain ?? null,
      entityIds: [],
    }));

    let series: ReturnType<typeof buildBeliefSeries> = [];
    if (nodes.length > 0) {
      const ids = nodes.map((n) => n.id);
      const relR = await this.deps.db.query(
        `SELECT rel, src_id, dst_id, dst_type, confidence
           FROM mn_relations
          WHERE status = 'active'
            AND src_id = ANY($1::uuid[])
            AND (dst_id = ANY($1::uuid[]) OR rel = 'about')`,
        [ids],
      );
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const relations: BeliefRelation[] = [];
      for (const e of relR.rows as any[]) {
        if (e.rel === 'about') {
          if (e.dst_type === 'content.entity' || e.dst_type === 'ce.entity') {
            byId.get(String(e.src_id))?.entityIds?.push(String(e.dst_id));
          }
          continue;
        }
        relations.push({
          rel: String(e.rel),
          srcId: String(e.src_id),
          dstId: String(e.dst_id),
          confidence: e.confidence == null ? null : Number(e.confidence),
        });
      }
      const meetingIds = [...new Set(nodes.map((n) => n.meetingId))];
      const tR = await this.deps.db.query(
        `SELECT meeting_id, between_ids, intensity, topic
           FROM mn_tensions
          WHERE meeting_id = ANY($1::text[])`,
        [meetingIds],
      );
      const tensions: BeliefTension[] = tR.rows.map((t: any) => ({
        meetingId: String(t.meeting_id),
        personIds: Array.isArray(t.between_ids) ? t.between_ids.map(String) : [],
        intensity: Number(t.intensity) || 0,
        topic: t.topic ?? undefined,
      }));
      series = buildBeliefSeries({ nodes, relations, tensions });
    }

    let updated = 0;
    for (const g of series) {
      await this.deps.db.query(
        `INSERT INTO mn_belief_drift_series
           (person_id, topic_id, scope_id, points, last_updated_run_id, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, $5, NOW())
         ON CONFLICT (person_id, topic_id, scope_id)
         DO UPDATE SET
           points = EXCLUDED.points,
           last_updated_run_id = EXCLUDED.last_updated_run_id,
           updated_at = NOW()`,
        [g.personId, g.topicId, scopeId, JSON.stringify(g.points), runId ?? null],
      );
      updated += 1;
    }
    // 清掉本 scope 下没有再产出的旧序列（派生缓存；多为旧占位值）
    await this.deps.db.query(
      `DELETE FROM mn_belief_drift_series
        WHERE scope_id = $1
          AND NOT ((person_id::text || '::' || topic_id) = ANY($2::text[]))`,
      [scopeId, series.map((g) => `${g.personId}::${g.topicId}`)],
    );
    return { updated };
  }

  async list(scopeId: string, filter?: { personId?: string; topicId?: string }) {
    const where: string[] = ['scope_id = $1'];
    const params: any[] = [scopeId];
    if (filter?.personId) { params.push(filter.personId); where.push(`person_id = $${params.length}`); }
    if (filter?.topicId)  { params.push(filter.topicId);  where.push(`topic_id  = $${params.length}`); }
    const r = await this.deps.db.query(
      `SELECT person_id, topic_id, points, updated_at
         FROM mn_belief_drift_series
         WHERE ${where.join(' AND ')}
         ORDER BY updated_at DESC`,
      params,
    );
    return r.rows;
  }
}
