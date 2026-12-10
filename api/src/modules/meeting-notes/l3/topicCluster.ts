// api/src/modules/meeting-notes/l3/topicCluster.ts
// 纯确定性议题聚类与 4 段脉络组装器（ADR-006 P2.2 / PRD-014 M1，零 LLM）

import { buildViewMeta, type ViewMetaRowLike } from '../../../kernel/contracts/index.js';
import type {
  RawAssumptionRow,
  RawCommitmentRow,
  RawDecisionRow,
  RawQuestionRow,
  RawTensionRow,
  TopicAssemblyInput,
  TopicBrief,
  TopicBriefsResult,
} from './topicTypes.js';

export type * from './topicTypes.js';

const CLUSTER_RELS = new Set([
  'resolves', 'blocks', 'contested_by', 'underpins', 'implements',
  'threatens', 'inverse_of', 'based_on', 'supersedes', 'rejected_at',
  'supports', 'abstracted_from', 'affects', 'same_as',
]);

function normalizeText(raw: string): string {
  return String(raw ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

export function bigramJaccard(a: string, b: string): number {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (na.length < 2 || nb.length < 2) return 0;
  const sa = new Set<string>();
  const sb = new Set<string>();
  for (let i = 0; i < na.length - 1; i++) sa.add(na.slice(i, i + 2));
  for (let i = 0; i < nb.length - 1; i++) sb.add(nb.slice(i, i + 2));
  let inter = 0;
  for (const g of sa) if (sb.has(g)) inter += 1;
  const union = sa.size + sb.size - inter;
  return union === 0 ? 0 : inter / union;
}

function toAnchors(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  return Array.from(new Set(v.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n >= 0))).sort((a, b) => a - b);
}

function attributedPositions(t: RawTensionRow) {
  const ids = t.between_ids ?? [];
  const names = t.between_names ?? [];
  const positions: Array<{ index: number; text: string; reported: boolean; anchors: number[] }> = [];
  for (const moment of Array.isArray(t.moments) ? t.moments : []) {
    let speaker: string, text: string, reported = false, turn: number | undefined;
    if (typeof moment === 'string') {
      const match = /^([^:：\n]+?)(?:\s*[（(]#t(\d+)[)）])?\s*[:：]\s*(.+)$/su.exec(moment.trim());
      if (!match) continue;
      speaker = match[1].trim();
      text = match[3].trim();
      if (match[2]) turn = Number(match[2]);
      if (/^转述[:：]/u.test(text)) { reported = true; text = text.slice(3).trim(); }
    } else if (moment && typeof moment === 'object') {
      speaker = String(moment.who || moment.by || '').trim();
      const body = moment.quote || moment.text;
      if (typeof body !== 'string') continue;
      text = body.trim();
      reported = moment.reported === true;
      if (Number.isInteger(moment.turn)) turn = moment.turn;
    } else continue;
    if (!speaker || !text) continue;
    const matches = names.flatMap((name, i) => name && (name === speaker || ids[i] === speaker) ? [i] : []);
    if (matches.length !== 1) continue;
    const index = matches[0];
    if (!positions.some(p => p.index === index && p.text === text)) {
      positions.push({ index, text, reported, anchors: turn === undefined ? [] : toAnchors([turn]) });
    }
  }
  return positions.filter(p => !positions.some(other => other.index !== p.index && other.text === p.text));
}

function toIsoDate(v: string | Date | null | undefined): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

type NodeKind = 'decision' | 'commitment' | 'assumption' | 'question' | 'risk' | 'judgment' | 'tension' | 'counterfactual';
interface ClusterNode { key: string; kind: NodeKind; id: string; text: string; entities: Set<string>; }

class UnionFind {
  private parent = new Map<string, string>();
  add(x: string) { if (!this.parent.has(x)) this.parent.set(x, x); }
  find(x: string): string {
    const p = this.parent.get(x);
    if (!p || p === x) return x;
    const root = this.find(p);
    this.parent.set(x, root);
    return root;
  }
  union(a: string, b: string) {
    if (!this.parent.has(a) || !this.parent.has(b)) return;
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

function nodeKey(type: string, id: string): string {
  const norm = type.startsWith('mn.') ? type.slice(3) : type;
  return `${norm === 'open_question' ? 'question' : norm}:${id}`;
}

function formatDecisionDisplayState(d: RawDecisionRow): string {
  if (d.is_current === false) return 'superseded';
  if (d.needs_review) return 'needs_review';
  if (d.weakest_assumption_grade === 'C' || d.weakest_assumption_grade === 'D') return 'weak_evidence';
  return 'active';
}

function mapCommitment(c: RawCommitmentRow) {
  return {
    id: c.id,
    text: c.text,
    ownerName: c.owner_name ?? c.raw_name ?? null,
    rawName: c.raw_name ?? null,
    personId: c.person_id ?? null,
    state: c.state,
    progress: c.progress == null ? null : Number(c.progress),
    dueAt: toIsoDate(c.due_at),
    overdueDays: c.overdue_days == null ? null : Number(c.overdue_days),
    unowned: Boolean(c.unowned ?? !c.person_id),
    proposedRelationCount: Number(c.proposed_relation_count ?? 0),
    anchors: toAnchors(c.anchor_turns),
    meetingId: c.meeting_id ?? null,
  };
}

export function questionAnchorMeeting(q: RawQuestionRow): string | null {
  if (q.anchor_run_meeting) return q.anchor_run_meeting;
  // Staged question nodes and their turn numbers are keyed by the first meeting.
  // Linking another meeting updates the ledger chronology without moving the evidence.
  if (q.source === 'staged' && q.first_meeting) return q.first_meeting;
  if (q.first_meeting && q.last_meeting && q.first_meeting !== q.last_meeting) return null;
  return q.first_meeting ?? q.last_meeting ?? null;
}

export function assembleTopicBriefs(input: TopicAssemblyInput): TopicBriefsResult {
  const allMetaRows: ViewMetaRowLike[] = [
    ...input.decisions, ...input.commitments, ...input.assumptions,
    ...input.questions, ...input.risks, ...input.judgments, ...input.tensions, ...input.counterfactuals,
  ];

  const uf = new UnionFind();
  const nodes = new Map<string, ClusterNode>();
  const register = (kind: NodeKind, id: string, text: string) => {
    const key = `${kind}:${id}`;
    if (!nodes.has(key)) {
      nodes.set(key, { key, kind, id, text, entities: new Set() });
      uf.add(key);
    }
  };

  for (const d of input.decisions) register('decision', d.id, `${d.title} ${d.rationale ?? ''}`);
  for (const c of input.commitments) register('commitment', c.id, c.text);
  for (const a of input.assumptions) register('assumption', a.id, a.text);
  for (const q of input.questions) register('question', q.id, q.text);
  for (const r of input.risks) register('risk', r.id, r.text);
  for (const j of input.judgments) register('judgment', j.id, j.text);
  for (const t of input.tensions) register('tension', t.id, `${t.topic ?? ''} ${t.summary ?? ''}`);
  for (const cf of input.counterfactuals) register('counterfactual', cf.id, cf.rejected_path);

  if (nodes.size === 0) {
    return {
      targetKind: input.targetKind,
      targetId: input.targetId,
      title: input.title,
      topics: [],
      pendingProposedCount: 0,
      pendingUnownedCount: 0,
      meta: buildViewMeta([], { quoteHitRate: input.quoteHitRate, forceDegraded: input.forceDegraded }),
    };
  }

  const implementsTarget = new Map<string, string>();
  const entityToNodes = new Map<string, string[]>();
  const entityNames = new Map<string, string>();

  for (const a of input.assumptions) {
    for (const did of a.affected_decisions ?? []) uf.union(`assumption:${a.id}`, `decision:${did}`);
  }
  for (const cf of input.counterfactuals) {
    if (cf.rejected_at_decision_id) uf.union(`counterfactual:${cf.id}`, `decision:${cf.rejected_at_decision_id}`);
  }
  for (const rel of input.relations) {
    if (rel.status === 'rejected' || rel.status === 'retracted') continue;
    const sk = nodeKey(rel.src_type, rel.src_id);
    const dk = nodeKey(rel.dst_type, rel.dst_id);
    if (rel.rel === 'about' && (rel.dst_type === 'content.entity' || rel.dst_type === 'ce.entity')) {
      const node = nodes.get(sk);
      if (node) {
        node.entities.add(rel.dst_id);
        if (rel.entity_name) entityNames.set(rel.dst_id, rel.entity_name);
        (entityToNodes.get(rel.dst_id) ?? entityToNodes.set(rel.dst_id, []).get(rel.dst_id)!).push(sk);
      }
      continue;
    }
    if (rel.rel === 'implements' && sk.startsWith('commitment:') && dk.startsWith('decision:')) {
      implementsTarget.set(rel.src_id, rel.dst_id);
    }
    if (CLUSTER_RELS.has(rel.rel) && nodes.has(sk) && nodes.has(dk)) uf.union(sk, dk);
  }

  for (const list of entityToNodes.values()) {
    if (list.length >= 2 && list.length <= 8) {
      for (let i = 1; i < list.length; i++) uf.union(list[0], list[i]);
    }
  }

  const seedKeys = [...nodes.values()]
    .filter((n) => n.kind === 'decision' || n.kind === 'question' || n.kind === 'tension')
    .map((n) => n.key);

  for (const node of nodes.values()) {
    let bestSeed: string | null = null;
    let bestScore = 0.35;
    for (const sk of seedKeys) {
      if (uf.find(sk) === uf.find(node.key)) continue;
      const sim = bigramJaccard(node.text, nodes.get(sk)!.text);
      if (sim >= bestScore) { bestScore = sim; bestSeed = sk; }
    }
    if (bestSeed) uf.union(bestSeed, node.key);
  }

  const groups = new Map<string, ClusterNode[]>();
  for (const n of nodes.values()) {
    const root = uf.find(n.key);
    (groups.get(root) ?? groups.set(root, []).get(root)!).push(n);
  }

  const decMap = new Map(input.decisions.map((d) => [d.id, d]));
  const cmtMap = new Map(input.commitments.map((c) => [c.id, c]));
  const asmMap = new Map(input.assumptions.map((a) => [a.id, a]));
  const qMap = new Map(input.questions.map((q) => [q.id, q]));
  const riskMap = new Map(input.risks.map((r) => [r.id, r]));
  const jdgMap = new Map(input.judgments.map((j) => [j.id, j]));
  const tenMap = new Map(input.tensions.map((t) => [t.id, t]));
  const cfMap = new Map(input.counterfactuals.map((cf) => [cf.id, cf]));

  const topics: TopicBrief[] = [];
  let idx = 0;

  const { sourceEvidenceByNode } = input;
  for (const [root, members] of groups.entries()) {
    idx += 1;
    const decs = members.filter((m) => m.kind === 'decision').map((m) => decMap.get(m.id)!).filter(Boolean);
    const cmts = members.filter((m) => m.kind === 'commitment').map((m) => cmtMap.get(m.id)!).filter(Boolean);
    const asms = members.filter((m) => m.kind === 'assumption').map((m) => asmMap.get(m.id)!).filter(Boolean);
    const qs = members.filter((m) => m.kind === 'question').map((m) => qMap.get(m.id)!).filter(Boolean);
    const risks = members.filter((m) => m.kind === 'risk').map((m) => riskMap.get(m.id)!).filter(Boolean);
    const jdgs = members.filter((m) => m.kind === 'judgment').map((m) => jdgMap.get(m.id)!).filter(Boolean);
    const tens = members.filter((m) => m.kind === 'tension').map((m) => tenMap.get(m.id)!).filter(Boolean);
    const cfs = members.filter((m) => m.kind === 'counterfactual').map((m) => cfMap.get(m.id)!).filter(Boolean);

    const title = decs[0]?.title ?? tens[0]?.topic ?? qs[0]?.text ?? risks[0]?.text ?? cmts[0]?.text ?? asms[0]?.text ?? jdgs[0]?.text ?? cfs[0]?.rejected_path ?? `议题 #${idx}`;
    const summary = decs[0]?.rationale || tens[0]?.summary || (decs.length > 0 ? `形成 ${decs.length} 项决议，承接 ${cmts.length} 项承诺` : '') || (qs.length > 0 ? `存在 ${qs.length} 项待澄清问题` : '') || title;

    const tagSet = new Set<string>();
    for (const m of members) for (const eid of m.entities) if (entityNames.has(eid)) tagSet.add(entityNames.get(eid)!);
    for (const j of jdgs) if (j.domain) tagSet.add(j.domain);

    const backgroundFacts = asms
      .sort((a, b) => {
        const s = (x: RawAssumptionRow) => (x.state === 'confirmed' ? 10 : 0) + (x.grade === 'A' ? 4 : x.grade === 'B' ? 2 : 0);
        return s(b) - s(a);
      })
      .map((a) => ({
        id: a.id, text: a.text, kind: 'assumption' as const,
        grade: a.grade ?? null, state: a.state ?? null, anchors: toAnchors(a.anchor_turns),
      }));

    const formattedDecisions = decs.map((d, dIdx) => ({
      id: d.id, title: d.title, rationale: d.rationale ?? null,
      proposerName: d.proposer_name ?? null, proposerPersonId: d.proposer_person_id ?? null,
      isCurrent: d.is_current !== false, needsReview: Boolean(d.needs_review),
      reviewReason: d.review_reason ?? null, weakestAssumptionGrade: d.weakest_assumption_grade ?? null,
      displayState: formatDecisionDisplayState(d),
      proposedRelationCount: Number(d.proposed_relation_count ?? 0),
      anchors: toAnchors(d.anchor_turns), meetingId: d.meeting_id ?? null,
      commitments: cmts.filter((c) => implementsTarget.get(c.id) === d.id || (dIdx === 0 && !implementsTarget.has(c.id))).map(mapCommitment),
    }));

    const stanceMap = new Map<string, TopicBrief['stances'][number]>();
    const ensurePerson = (personId: string | null | undefined, name: string | null | undefined) => {
      const cleanName = (name ?? '').trim() || '未具名参会人';
      const key = personId ? `pid:${personId}` : `name:${cleanName}`;
      return stanceMap.get(key) ?? stanceMap.set(key, {
        personId: personId ?? null, name: cleanName, stance: 'reserved',
        claims: [], concerns: [], positions: [], openQuestions: [], progress: [],
      }).get(key)!;
    };

    for (const d of decs) if (d.proposer_person_id || d.proposer_name) {
      ensurePerson(d.proposer_person_id, d.proposer_name).claims.push({ id: d.id, text: d.title, kind: 'decision', anchors: toAnchors(d.anchor_turns) });
    }
    for (const j of jdgs) if (j.author_person_id || j.author_name) {
      ensurePerson(j.author_person_id, j.author_name).claims.push({ id: j.id, text: j.text, kind: 'judgment', anchors: toAnchors(j.anchor_turns) });
    }
    for (const cf of cfs) if (cf.rejected_by_person_id || cf.rejected_by_name) {
      const person = ensurePerson(cf.rejected_by_person_id, cf.rejected_by_name);
      (person.rejectedAlternatives ??= []).push({ id: cf.id, text: cf.rejected_path, anchors: toAnchors(cf.anchor_turns) });
    }
    for (const t of tens) {
      for (const { index, text, reported, anchors } of attributedPositions(t)) {
        ensurePerson(t.between_ids?.[index], t.between_names?.[index]).positions.push({ id: t.id, text, reported, anchors });
      }
    }
    for (const q of qs) if (q.owner_person_id || q.owner_name) {
      const source = questionAnchorMeeting(q);
      const local = source && (input.targetKind !== 'meeting' || source === input.targetId);
      ensurePerson(q.owner_person_id, q.owner_name).openQuestions.push({ id: q.id, text: q.text, status: q.status, anchors: local ? toAnchors(q.anchor_turns) : [] });
    }
    for (const c of cmts) {
      ensurePerson(c.person_id, c.owner_name ?? c.raw_name).progress.push({
        id: c.id, text: c.text, state: c.state,
        progress: c.progress == null ? null : Number(c.progress), unowned: Boolean(c.unowned ?? !c.person_id),
      });
    }
    const stances = [...stanceMap.values()].map((s) => {
      const hasClaims = s.claims.length > 0;
      const hasConcerns = s.concerns.length > 0;
      if (hasClaims) s.stance = hasConcerns ? 'mixed' : 'support';
      else if (hasConcerns) s.stance = 'oppose';
      else if (s.positions.length) s.stance = 'stated';
      else if (s.progress.length) s.stance = 'follow_up';
      else if (s.rejectedAlternatives?.length) s.stance = 'alternative';
      return s;
    });

    const formattedQuestions = qs.map((q) => {
      const times = Number(q.times_raised ?? 1);
      const meetingId = questionAnchorMeeting(q);
      const lastRaised = q.last_meeting ?? q.first_meeting;
      return {
        id: q.id, text: q.text, status: q.status, timesRaised: times,
        chronic: times >= 3 && q.status !== 'resolved',
        ownerName: q.owner_name ?? null, ownerPersonId: q.owner_person_id ?? null,
        proposedRelationCount: Number(q.proposed_relation_count ?? 0),
        anchors: meetingId ? toAnchors(q.anchor_turns) : [], meetingId,
        ...(lastRaised && lastRaised !== meetingId ? { lastRaisedMeetingId: lastRaised } : {}),
      };
    });
    const formattedRisks = risks.map((r) => ({
      id: r.id, text: r.text, severity: r.severity ?? null,
      heat: r.heat == null ? null : Number(r.heat), trend: r.trend ?? null,
      hasAction: Boolean(r.has_action), proposedRelationCount: Number(r.proposed_relation_count ?? 0),
      anchors: toAnchors(r.anchor_turns),
    }));

    const topicRows: ViewMetaRowLike[] = [...decs, ...cmts, ...asms, ...qs, ...risks, ...jdgs, ...tens, ...cfs];
    const proposedRelationCount = topicRows.reduce((s, r) => s + Number(r.proposed_relation_count ?? 0), 0);
    const unownedCount = cmts.filter((c) => Boolean(c.unowned ?? !c.person_id)).length;
    const anchors = Array.from(new Set([
      ...backgroundFacts.flatMap((x) => x.anchors),
      ...formattedDecisions.flatMap((x) => [...x.anchors, ...x.commitments.flatMap((c) => c.anchors)]),
      ...formattedQuestions.flatMap(x => input.targetKind === 'meeting' && x.meetingId && x.meetingId !== input.targetId ? [] : x.anchors),
      ...formattedRisks.flatMap((x) => x.anchors),
      ...tens.filter(t => input.targetKind === 'meeting' && t.meeting_id === input.targetId).flatMap(t => toAnchors(t.anchor_turns)),
      ...stances.flatMap((s) => s.positions.flatMap((p) => p.anchors)),
      ...(input.targetKind === 'meeting' ? [...cmts, ...jdgs, ...cfs].flatMap(row => toAnchors(row.anchor_turns)) : []),
    ])).sort((a, b) => a - b);

    topics.push({
      ...(sourceEvidenceByNode && { sourceEvidence: members.flatMap(m => sourceEvidenceByNode.get(m.key) ?? []) }),
      id: `topic-${idx}-${root.slice(0, 12)}`,
      title: title.slice(0, 140),
      summary: summary.slice(0, 260),
      tags: [...tagSet].slice(0, 6),
      hasTension: tens.some(t => t.reviewedDisagreement !== false),
      needsReview: formattedDecisions.some((d) => d.needsReview) || proposedRelationCount > 0,
      hasChronicQuestion: formattedQuestions.some((q) => q.chronic),
      backgroundFacts,
      decisions: formattedDecisions,
      stances,
      openQuestions: formattedQuestions,
      risks: formattedRisks,
      anchors,
      proposedRelationCount,
      unownedCount,
      meta: buildViewMeta(topicRows, { quoteHitRate: input.quoteHitRate, forceDegraded: input.forceDegraded }),
    });
  }

  topics.sort((a, b) => {
    const score = (t: TopicBrief) =>
      t.decisions.length * 10 + (t.needsReview ? 5 : 0) + (t.hasTension ? 4 : 0) +
      t.openQuestions.length * 3 + t.risks.length * 2 + t.stances.length;
    return score(b) - score(a);
  });

  const pendingProposedCount = topics.reduce((s, t) => s + t.proposedRelationCount, 0);
  const pendingUnownedCount = topics.reduce((s, t) => s + t.unownedCount, 0);
  return {
    targetKind: input.targetKind,
    targetId: input.targetId,
    title: input.title,
    topics,
    pendingProposedCount,
    pendingUnownedCount,
    meta: buildViewMeta(allMetaRows, {
      quoteHitRate: input.quoteHitRate,
      proposedRelationCount: pendingProposedCount,
      forceDegraded: input.forceDegraded,
    }),
  };
}
