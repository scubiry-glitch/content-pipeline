// l3/knowledgeDerivations.ts — ADR-005 G3.5 · 替换占位计算（纯函数）
//
// 旧实现是桩 / 占位（ADR §2 问题清单）：
//   - consensus_track：同一场会议所有议题共用一个“发言人占比”分数
//   - topic_lineage：链条里只有 birth 节点，last_active 取 assets.created_at
//   - beliefDrift：用 generality_score*2-1 冒充立场值
//   - 命中率：mn_mental_model_hit_stats 与 mn_model_hitrates 重复计算
//
// 这里只放纯函数，SQL 装载在各 computer 里；单测直接覆盖这些函数。

import { textSimilarity } from '../runs/nodeIdentity.js';

// ============================================================
// consensus_track：按议题分别计算
// ============================================================

export interface ConsensusTension { id: string; topic: string; intensity: number; personIds: string[] }
export interface ConsensusSilence { personId: string; topicId: string; state: string }
export interface ConsensusDecision { id: string; title: string }

export interface TopicConsensusInput {
  topic: string;
  /** 议题节点直接对应的决策（议题本身是决策 / 有 resolves 边指向该问题） */
  topicDecisionIds?: string[];
  /** 议题节点本身是张力时，直接计入 */
  topicTensionIds?: string[];
  tensions: ConsensusTension[];
  silences: ConsensusSilence[];
  decisions: ConsensusDecision[];
  /** 有 contested_by 边的决策（有分歧仍然通过） */
  contestedDecisionIds: Set<string>;
}

export interface TopicConsensus {
  consensusScore: number;
  divergencePersons: string[];
  dominantView: string | null;
  evidenceRefs: Array<{ type: string; id: string }>;
  /** 命中的信号条数；0 = 没有任何依据（分数为中性 0.5） */
  signals: number;
}

export const CONSENSUS_TENSION_MATCH = 0.3;
export const CONSENSUS_DECISION_MATCH = 0.35;
export const CONSENSUS_SILENCE_MATCH = 0.3;

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

function topicMatches(topic: string, other: string, threshold: number): boolean {
  if (!other) return false;
  const a = topic.trim();
  const b = other.trim();
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  return textSimilarity(a, b) >= threshold;
}

/**
 * 单个议题的共识度（0 = 分裂，1 = 一致）：
 *   基线 0.5；
 *   有对应决策 +0.3（决策带 contested_by 边只 +0.1）；
 *   命中的张力：- 最大强度 × 0.5，每多一条再 -0.05；
 *   议题上的异常沉默（压住的分歧）每人 -0.05，最多 -0.15；正常发言不计。
 */
export function scoreTopicConsensus(input: TopicConsensusInput): TopicConsensus {
  const topic = String(input.topic ?? '');
  const evidence: Array<{ type: string; id: string }> = [];
  const divergence = new Set<string>();

  const directDecisions = new Set(input.topicDecisionIds ?? []);
  const decisions = input.decisions.filter(
    (d) => directDecisions.has(d.id) || topicMatches(topic, d.title, CONSENSUS_DECISION_MATCH),
  );
  const directTensions = new Set(input.topicTensionIds ?? []);
  const tensions = input.tensions.filter(
    (t) => directTensions.has(t.id) || topicMatches(topic, t.topic, CONSENSUS_TENSION_MATCH),
  );
  const abnormal = input.silences.filter(
    (s) => s.state === 'abnormal_silence' && topicMatches(topic, s.topicId, CONSENSUS_SILENCE_MATCH),
  );

  let score = 0.5;
  if (decisions.length > 0) {
    const allContested = decisions.every((d) => input.contestedDecisionIds.has(d.id));
    score += allContested ? 0.1 : 0.3;
    for (const d of decisions) evidence.push({ type: 'mn.decision', id: d.id });
  }
  if (tensions.length > 0) {
    const maxIntensity = Math.max(...tensions.map((t) => Math.max(0, Math.min(1, Number(t.intensity) || 0))));
    score -= maxIntensity * 0.5 + 0.05 * (tensions.length - 1);
    for (const t of tensions) {
      evidence.push({ type: 'mn.tension', id: t.id });
      for (const p of t.personIds ?? []) if (p) divergence.add(p);
    }
  }
  const silentPersons = new Set(abnormal.map((s) => s.personId).filter(Boolean));
  if (silentPersons.size > 0) score -= Math.min(0.15, 0.05 * silentPersons.size);

  const dominant =
    decisions.find((d) => !input.contestedDecisionIds.has(d.id)) ?? decisions[0] ?? null;

  return {
    consensusScore: round2(Math.max(0, Math.min(1, score))),
    divergencePersons: [...divergence],
    dominantView: dominant ? dominant.title : null,
    evidenceRefs: evidence,
    signals: decisions.length + tensions.length + silentPersons.size,
  };
}

// ============================================================
// topic_lineage：链条补全
// ============================================================

export interface LineageEvent {
  meeting_id: string;
  role: 'birth' | 'mention' | 'decision' | 'death';
  at: string | null;
  decision_id?: string;
}

export interface TopicLineageInput {
  birthMeetingId: string | null;
  /** 提起过它的会议（G0.2 的 raised_meeting_ids + first/last_raised） */
  raisedMeetingIds: string[];
  /** re_raises 边所在会议 */
  reRaiseMeetingIds: string[];
  /** resolves 边：哪个决策、在哪场会议解决了它 */
  resolutions: Array<{ meetingId: string; decisionId: string }>;
  status: string | null;
  meetingDates: Map<string, string | Date | null>;
  now?: Date;
  endangeredDays?: number;
  deadDays?: number;
}

export interface TopicLineage {
  chain: LineageEvent[];
  lastActiveAt: string | null;
  mentionCount: number;
  healthState: 'alive' | 'endangered' | 'dead';
}

const ROLE_ORDER: Record<LineageEvent['role'], number> = { birth: 0, mention: 1, decision: 2, death: 3 };

function isoOf(v: string | Date | null | undefined): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function buildTopicLineage(input: TopicLineageInput): TopicLineage {
  const dateOf = (m: string) => isoOf(input.meetingDates.get(m) ?? null);
  const mentioned = new Set<string>();
  for (const m of [...input.raisedMeetingIds, ...input.reRaiseMeetingIds]) if (m) mentioned.add(m);
  if (input.birthMeetingId) mentioned.add(input.birthMeetingId);

  // birth = 显式出生会议；没有就取最早的提及
  const sortedMentions = [...mentioned].sort((a, b) => cmpDate(dateOf(a), dateOf(b)));
  const birth = input.birthMeetingId ?? sortedMentions[0] ?? null;

  const events: LineageEvent[] = [];
  if (birth) events.push({ meeting_id: birth, role: 'birth', at: dateOf(birth) });
  for (const m of sortedMentions) {
    if (m === birth) continue;
    events.push({ meeting_id: m, role: 'mention', at: dateOf(m) });
  }
  const seenDecision = new Set<string>();
  for (const r of input.resolutions) {
    if (!r.meetingId || seenDecision.has(r.decisionId)) continue;
    seenDecision.add(r.decisionId);
    events.push({ meeting_id: r.meetingId, role: 'decision', at: dateOf(r.meetingId), decision_id: r.decisionId });
  }
  events.sort((a, b) => cmpDate(a.at, b.at) || ROLE_ORDER[a.role] - ROLE_ORDER[b.role]);

  const resolved = input.status === 'resolved';
  if (resolved && events.length > 0) {
    // 死亡点：最后一个决策所在会议；没有决策边时落在最后一次活动
    const lastDecision = [...events].reverse().find((e) => e.role === 'decision' && e.at);
    const lastDated = [...events].reverse().find((e) => e.at) ?? events[events.length - 1];
    const at = lastDecision ?? lastDated;
    events.push({ meeting_id: at.meeting_id, role: 'death', at: at.at });
  }

  const dated = events.map((e) => e.at).filter((x): x is string => !!x).sort();
  const lastActiveAt = dated.length ? dated[dated.length - 1] : null;
  const meetings = new Set(events.map((e) => e.meeting_id));

  let healthState: TopicLineage['healthState'] = 'alive';
  if (resolved) healthState = 'dead';
  else if (lastActiveAt) {
    const now = input.now ?? new Date();
    const ageDays = (now.getTime() - new Date(lastActiveAt).getTime()) / 86_400_000;
    if (ageDays > (input.deadDays ?? 90)) healthState = 'dead';
    else if (ageDays > (input.endangeredDays ?? 30)) healthState = 'endangered';
  }

  return { chain: events, lastActiveAt, mentionCount: meetings.size, healthState };
}

/** 有日期的在前、按时间升序；缺日期的排最后 */
function cmpDate(a: string | null, b: string | null): number {
  if (a && b) return a < b ? -1 : a > b ? 1 : 0;
  if (a) return -1;
  if (b) return 1;
  return 0;
}

// ============================================================
// beliefDrift：立场来自本人节点 + L2 关系
// ============================================================

export interface BeliefNode {
  id: string;
  kind: 'decision' | 'judgment';
  personId: string;
  meetingId: string;
  date: string | Date | null;
  text: string;
  confidence: number | null;
  domain?: string | null;
  /** about 边指向的主体 */
  entityIds?: string[];
}

export interface BeliefRelation { rel: string; srcId: string; dstId: string; confidence: number | null }
export interface BeliefTension { meetingId: string; personIds: string[]; intensity: number; topic?: string }

export interface BeliefPoint {
  meeting_id: string;
  date: string | null;
  value: number;
  confidence: number;
  note?: string;
}

export interface BeliefSeries { personId: string; topicId: string; points: BeliefPoint[] }

/** 与前一立场同向的关系 */
const SAME_STANCE = new Set(['reaffirms', 'based_on', 'reuses', 'confirms', 'validates', 'progresses', 'completes']);
/** 与前一立场反向的关系 */
const FLIP_STANCE = new Set(['supersedes', 'invalidates', 'falsifies', 'cancels', 'inverse_of']);

/**
 * 每个人、每个话题一条立场序列：
 *   话题 = 本人节点按「L2 边相连 / 同一 about 主体 / 同一判断 domain」聚成的连通块；
 *     topic_id 优先 `entity:<主体>`，其次判断 domain，再次 `chain:<最早节点>`；
 *   第一个点 +1（本人提出该立场）；之后每个点看它与本人更早节点之间的边：
 *     同向关系沿用前值符号，反向关系翻转，没有边则沿用前值但置信度降为 0.4；
 *   本人在同场会议参与张力 → 该点强度 × (1 - 强度/2)；
 *   少于 2 个点的不算漂移序列，不产出。
 * 别人推翻本人的决策不算本人立场变化（只看同一人节点之间的边）。
 */
export function buildBeliefSeries(input: {
  nodes: BeliefNode[];
  relations: BeliefRelation[];
  tensions: BeliefTension[];
}): BeliefSeries[] {
  const byPerson = new Map<string, BeliefNode[]>();
  for (const n of input.nodes) {
    if (!n.personId || !n.id) continue;
    const list = byPerson.get(n.personId) ?? [];
    list.push(n);
    byPerson.set(n.personId, list);
  }

  const out: BeliefSeries[] = [];
  for (const [personId, nodes] of byPerson) {
    const ids = new Set(nodes.map((n) => n.id));
    // union-find
    const parent = new Map<string, string>(nodes.map((n) => [n.id, n.id]));
    const find = (x: string): string => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r)!;
      parent.set(x, r);
      return r;
    };
    const union = (a: string, b: string) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent.set(ra, rb);
    };
    const personEdges = input.relations.filter((r) => ids.has(r.srcId) && ids.has(r.dstId) && r.srcId !== r.dstId);
    for (const e of personEdges) union(e.srcId, e.dstId);
    const byKey = new Map<string, string>();
    for (const n of nodes) {
      const keys = [
        ...(n.entityIds ?? []).map((e) => `entity:${e}`),
        ...(n.kind === 'judgment' && n.domain ? [`domain:${n.domain}`] : []),
      ];
      for (const k of keys) {
        const prev = byKey.get(k);
        if (prev) union(prev, n.id);
        else byKey.set(k, n.id);
      }
    }

    const groups = new Map<string, BeliefNode[]>();
    for (const n of nodes) {
      const r = find(n.id);
      const g = groups.get(r) ?? [];
      g.push(n);
      groups.set(r, g);
    }

    for (const g of groups.values()) {
      if (g.length < 2) continue;
      g.sort((a, b) => cmpDate(isoOf(a.date), isoOf(b.date)) || a.id.localeCompare(b.id));
      const topicId = topicIdOf(g);
      const signs = new Map<string, number>();
      const points: BeliefPoint[] = [];
      for (let i = 0; i < g.length; i++) {
        const n = g[i];
        let sign = 1;
        let confidence = clamp01(n.confidence ?? 0.7);
        let note = n.text.slice(0, 60);
        if (i > 0) {
          const earlier = new Set(g.slice(0, i).map((x) => x.id));
          // 取连到最近一个更早节点的边
          let edge: { rel: string; other: string; confidence: number | null } | null = null;
          for (let j = i - 1; j >= 0 && !edge; j--) {
            const o = g[j].id;
            const e = personEdges.find(
              (r) => (r.srcId === n.id && r.dstId === o) || (r.dstId === n.id && r.srcId === o),
            );
            if (e && earlier.has(o) && (SAME_STANCE.has(e.rel) || FLIP_STANCE.has(e.rel))) {
              edge = { rel: e.rel, other: o, confidence: e.confidence };
            }
          }
          if (edge) {
            const base = signs.get(edge.other) ?? 1;
            sign = FLIP_STANCE.has(edge.rel) ? -base : base;
            confidence = clamp01(edge.confidence ?? 0.7);
            note = `[${edge.rel}] ${note}`;
          } else {
            sign = signs.get(g[i - 1].id) ?? 1;
            confidence = 0.4;
            note = `[no-relation] ${note}`;
          }
        }
        signs.set(n.id, sign);
        let value = sign;
        const tension = input.tensions
          .filter((t) => t.meetingId === n.meetingId && (t.personIds ?? []).includes(personId))
          .reduce((m, t) => Math.max(m, clamp01(Number(t.intensity) || 0)), 0);
        if (tension > 0) {
          value = sign * (1 - tension / 2);
          note = `${note} · contested`;
        }
        points.push({
          meeting_id: n.meetingId,
          date: isoOf(n.date),
          value: Math.round(value * 1000) / 1000,
          confidence: Math.round(confidence * 100) / 100,
          note,
        });
      }
      out.push({ personId, topicId, points });
    }
  }
  return out;
}

function topicIdOf(g: BeliefNode[]): string {
  const entities = g.flatMap((n) => n.entityIds ?? []).sort();
  if (entities.length) return `entity:${entities[0]}`.slice(0, 120);
  const domain = g.find((n) => n.kind === 'judgment' && n.domain)?.domain;
  if (domain) return String(domain).slice(0, 120);
  return `chain:${g[0].id}`.slice(0, 120);
}

function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.max(0, Math.min(1, x));
}

// ============================================================
// 命中率 flag（沿用 mn_mental_model_hit_stats 的口径）
// ============================================================

export type HitRateFlag = 'priority' | 'downweight' | 'unused' | 'neutral';

/** ≥80% priority；<65% 且 30 天趋势低于整体 downweight；0 次 unused；其余 neutral */
export function hitRateFlag(invocations: number, hitRate: number, trend30d: number): HitRateFlag {
  if (!invocations) return 'unused';
  if (hitRate >= 0.8) return 'priority';
  if (hitRate < 0.65 && trend30d < hitRate) return 'downweight';
  return 'neutral';
}
