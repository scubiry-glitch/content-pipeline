// api/src/modules/meeting-notes/l3/topicCluster.ts
// 纯确定性议题聚类与 4 段脉络组装器（ADR-006 P2.2 / PRD-014 M1，零 LLM）

import { buildViewMeta, type ViewMetaRowLike } from '../../../kernel/contracts/index.js';
import type {
  RawAgendaMemberRow,
  RawAssumptionRow,
  RawCommitmentRow,
  RawDecisionRow,
  RawQuestionRow,
  RawTensionRow,
  RawStanceRow,
  SummaryMarkItem,
  SummaryMarkRow,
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

function bigrams(raw: string): Set<string> {
  const n = normalizeText(raw);
  const out = new Set<string>();
  for (let i = 0; i < n.length - 1; i++) out.add(n.slice(i, i + 2));
  return out;
}

/** a 的二元组有多大比例出现在 b 里（b 可以是一大段拼接文本） */
export function bigramContainment(a: string, b: string): number {
  const sa = bigrams(a);
  if (sa.size === 0) return 0;
  const sb = bigrams(b);
  let inter = 0;
  for (const g of sa) if (sb.has(g)) inter += 1;
  return inter / sa.size;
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

type NodeKind = 'decision' | 'commitment' | 'assumption' | 'question' | 'risk' | 'judgment' | 'tension' | 'counterfactual' | 'claim' | 'stance';
interface ClusterNode { key: string; kind: NodeKind; id: string; text: string; entities: Set<string>; anchors: number[]; }

interface TopicGroup {
  key: string;
  kind: 'agenda' | 'cluster' | 'other';
  agendaItemId: string | null;
  title: string | null;
  members: ClusterNode[];
}

const MEMBER_KIND: Record<RawAgendaMemberRow['node_type'], NodeKind> = {
  decision: 'decision', commitment: 'commitment', assumption: 'assumption', question: 'question',
  risk: 'risk', claim: 'claim', stance: 'stance',
};

/** 文本 + 轮次挂靠的最低分：低于它进「其他」 */
const AGENDA_ATTACH_MIN = 0.2;

function tensionAnchors(t: RawTensionRow): number[] {
  const turns: number[] = [...toAnchors(t.anchor_turns)];
  for (const m of Array.isArray(t.moments) ? t.moments : []) {
    const turn = m && typeof m === 'object' ? (m as { turn?: unknown }).turn : undefined;
    if (typeof turn === 'number' && Number.isInteger(turn)) turns.push(turn);
    if (typeof m === 'string') for (const x of m.matchAll(/#t(\d+)/g)) turns.push(Number(x[1]));
  }
  return toAnchors(turns);
}

const STATEMENT_ORDER = ['oppose', 'concern', 'conditional', 'support', 'proposal'] as const;

/** 显式立场 → 人物总体立场：反对优先；有顾虑又有赞成 / 方案记为 mixed */
function stanceFromStatements(list: Array<{ stance: RawStanceRow['stance'] }>): TopicBrief['stances'][number]['stance'] | null {
  if (list.length === 0) return null;
  const has = new Set(list.map((x) => x.stance));
  if (has.has('oppose')) return 'oppose';
  if (has.has('concern') && (has.has('support') || has.has('proposal'))) return 'mixed';
  for (const k of STATEMENT_ORDER) if (has.has(k)) return k;
  return null;
}

/**
 * 按议程项分组（G6.1）：成员表里的节点直接归组；Stage 3 节点（判断 / 张力 / 反事实）与其他未归组节点
 * 先沿关系找已归组的邻居（优先决议）继承议程项，否则按「文本包含度 + 引用轮次重叠」挂到最像的议程项，
 * 仍不够像的进「其他」。一个节点可以出现在多个议程项里（抽取时多挂）。
 */
function groupByAgenda(
  agenda: NonNullable<TopicAssemblyInput['agenda']>,
  nodes: Map<string, ClusterNode>,
  adjacency: Map<string, string[]>,
): TopicGroup[] {
  const items = [...agenda.items].sort((a, b) => a.ord - b.ord);
  const byItem = new Map<string, ClusterNode[]>(items.map((t) => [t.id, []]));
  const nodeItems = new Map<string, string[]>();
  for (const m of agenda.members) {
    const node = nodes.get(`${MEMBER_KIND[m.node_type]}:${m.node_id}`);
    const list = byItem.get(m.agenda_item_id);
    if (!node || !list || list.includes(node)) continue;
    list.push(node);
    (nodeItems.get(node.key) ?? nodeItems.set(node.key, []).get(node.key)!).push(m.agenda_item_id);
  }
  // 挂靠用的议程项画像：标题 + 已归组节点文本 + 引用轮次
  const profile = new Map(items.map((t) => {
    const members = byItem.get(t.id)!;
    return [t.id, {
      title: t.title,
      text: [t.title, ...members.map((n) => n.text)].join(' '),
      anchors: new Set([...toAnchors(t.anchor_turns), ...members.flatMap((n) => n.anchors)]),
    }];
  }));
  const other: ClusterNode[] = [];
  const attachOrder: NodeKind[] = ['decision', 'commitment', 'assumption', 'question', 'risk', 'claim', 'stance', 'judgment', 'counterfactual', 'tension'];
  const pending = [...nodes.values()].filter((n) => !nodeItems.has(n.key))
    .sort((a, b) => attachOrder.indexOf(a.kind) - attachOrder.indexOf(b.kind));
  for (const node of pending) {
    let target: string | null = null;
    const neighbors = (adjacency.get(node.key) ?? []).filter((k) => nodeItems.has(k))
      .sort((a, b) => Number(b.startsWith('decision:')) - Number(a.startsWith('decision:')));
    if (neighbors.length) target = nodeItems.get(neighbors[0])![0];
    if (!target) {
      let best = AGENDA_ATTACH_MIN;
      for (const t of items) {
        const p = profile.get(t.id)!;
        const score = bigramContainment(node.text, p.text) + 0.5 * bigramContainment(node.text, p.title) +
          (node.anchors.some((a) => p.anchors.has(a)) ? 0.15 : 0);
        if (score >= best) { best = score; target = t.id; }
      }
    }
    if (target) {
      byItem.get(target)!.push(node);
      nodeItems.set(node.key, [target]);
    } else {
      other.push(node);
    }
  }
  const groups: TopicGroup[] = items
    .filter((t) => byItem.get(t.id)!.length > 0)
    .map((t) => ({ key: `agenda:${t.id}`, kind: 'agenda', agendaItemId: t.id, title: t.title, members: byItem.get(t.id)! }));
  if (other.length) groups.push({ key: 'agenda:other', kind: 'other', agendaItemId: null, title: '其他', members: other });
  return groups;
}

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

/** G6.2：纪要标记只在有值时展开，旧数据输出不变 */
export function summaryMarks(row: SummaryMarkRow): SummaryMarkItem {
  return {
    ...(row.origin === 'summary' ? { fromSummary: true } : {}),
    ...(row.summary_conflict?.note ? { summaryConflict: { quote: String(row.summary_conflict.quote ?? ''), note: String(row.summary_conflict.note) } } : {}),
  };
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
    ...summaryMarks(c),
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
  const register = (kind: NodeKind, id: string, text: string, anchors: unknown) => {
    const key = `${kind}:${id}`;
    if (!nodes.has(key)) {
      nodes.set(key, { key, kind, id, text, entities: new Set(), anchors: toAnchors(anchors) });
      uf.add(key);
    }
  };

  for (const d of input.decisions) register('decision', d.id, `${d.title} ${d.rationale ?? ''}`, d.anchor_turns);
  for (const c of input.commitments) register('commitment', c.id, c.text, c.anchor_turns);
  for (const a of input.assumptions) register('assumption', a.id, a.text, a.anchor_turns);
  for (const q of input.questions) register('question', q.id, q.text, q.anchor_turns);
  for (const r of input.risks) register('risk', r.id, r.text, r.anchor_turns);
  for (const j of input.judgments) register('judgment', j.id, j.text, j.anchor_turns);
  for (const t of input.tensions) register('tension', t.id, `${t.topic ?? ''} ${t.summary ?? ''}`, tensionAnchors(t));
  for (const cf of input.counterfactuals) register('counterfactual', cf.id, cf.rejected_path, cf.anchor_turns);
  // 事实 / 立场：有议程项时参与分组；旧的启发式聚类不吸收它们（避免单条事实成卡），统一进「其他」
  const agenda = input.agenda && input.agenda.items.length > 0 ? input.agenda : null;
  const extraNodes: ClusterNode[] = [
    ...(input.claims ?? []).map((k) => ({ key: `claim:${k.id}`, kind: 'claim' as const, id: k.id, text: k.text, entities: new Set<string>(), anchors: toAnchors(k.anchor_turns) })),
    ...(input.stances ?? []).map((st) => ({ key: `stance:${st.id}`, kind: 'stance' as const, id: st.id, text: st.text, entities: new Set<string>(), anchors: toAnchors(st.anchor_turns) })),
  ];
  if (agenda) for (const n of extraNodes) nodes.set(n.key, n);

  if (nodes.size === 0 && extraNodes.length === 0) {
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
  const adjacency = new Map<string, string[]>();
  const link = (a: string, b: string) => {
    if (!nodes.has(a) || !nodes.has(b)) return;
    (adjacency.get(a) ?? adjacency.set(a, []).get(a)!).push(b);
    (adjacency.get(b) ?? adjacency.set(b, []).get(b)!).push(a);
  };
  const entityToNodes = new Map<string, string[]>();
  const entityNames = new Map<string, string>();

  for (const a of input.assumptions) {
    for (const did of a.affected_decisions ?? []) { uf.union(`assumption:${a.id}`, `decision:${did}`); link(`assumption:${a.id}`, `decision:${did}`); }
  }
  for (const cf of input.counterfactuals) {
    if (cf.rejected_at_decision_id) {
      uf.union(`counterfactual:${cf.id}`, `decision:${cf.rejected_at_decision_id}`);
      link(`counterfactual:${cf.id}`, `decision:${cf.rejected_at_decision_id}`);
    }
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
    if (CLUSTER_RELS.has(rel.rel) && nodes.has(sk) && nodes.has(dk)) { uf.union(sk, dk); link(sk, dk); }
  }

  for (const list of entityToNodes.values()) {
    if (list.length >= 2 && list.length <= 8) {
      for (let i = 1; i < list.length; i++) uf.union(list[0], list[i]);
    }
  }

  let groupList: TopicGroup[];
  if (agenda) {
    groupList = groupByAgenda(agenda, nodes, adjacency);
  } else {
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
    groupList = [...groups.entries()].map(([root, members]) => ({ key: root, kind: 'cluster' as const, agendaItemId: null, title: null, members }));
    if (extraNodes.length) groupList.push({ key: 'cluster:other', kind: 'other', agendaItemId: null, title: '其他', members: extraNodes });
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
  const claimMap = new Map((input.claims ?? []).map((k) => [k.id, k]));
  const stanceRowMap = new Map((input.stances ?? []).map((st) => [st.id, st]));
  for (const group of groupList) {
    const { key: root, members } = group;
    idx += 1;
    const decs = members.filter((m) => m.kind === 'decision').map((m) => decMap.get(m.id)!).filter(Boolean);
    const cmts = members.filter((m) => m.kind === 'commitment').map((m) => cmtMap.get(m.id)!).filter(Boolean);
    const asms = members.filter((m) => m.kind === 'assumption').map((m) => asmMap.get(m.id)!).filter(Boolean);
    const qs = members.filter((m) => m.kind === 'question').map((m) => qMap.get(m.id)!).filter(Boolean);
    const risks = members.filter((m) => m.kind === 'risk').map((m) => riskMap.get(m.id)!).filter(Boolean);
    const jdgs = members.filter((m) => m.kind === 'judgment').map((m) => jdgMap.get(m.id)!).filter(Boolean);
    const tens = members.filter((m) => m.kind === 'tension').map((m) => tenMap.get(m.id)!).filter(Boolean);
    const cfs = members.filter((m) => m.kind === 'counterfactual').map((m) => cfMap.get(m.id)!).filter(Boolean);
    const clms = members.filter((m) => m.kind === 'claim').map((m) => claimMap.get(m.id)!).filter(Boolean);
    const sts = members.filter((m) => m.kind === 'stance').map((m) => stanceRowMap.get(m.id)!).filter(Boolean);

    const clusterTitle = decs[0]?.title ?? tens[0]?.topic ?? qs[0]?.text ?? risks[0]?.text ?? cmts[0]?.text ?? asms[0]?.text ?? jdgs[0]?.text ?? cfs[0]?.rejected_path ?? `议题 #${idx}`;
    const title = group.title ?? clusterTitle;
    const counted = [
      [decs.length, '项决议'], [sts.length, '条立场'], [tens.length, '处张力'], [qs.length, '个未决问题'],
      [risks.length, '项风险'], [cmts.length, '项承诺'], [clms.length + asms.length, '条背景'],
    ].filter(([n]) => Number(n) > 0).map(([n, label]) => `${n} ${label}`).join(' · ');
    let summary: string;
    if (group.kind !== 'cluster') summary = counted || title;
    else if (decs.length > 0) {
      const rationale = decs[0].rationale?.trim();
      if (rationale) summary = rationale;
      else if (tens.length > 0) {
        const currentTitles = decs.filter(d => d.is_current !== false).map(d => d.title.trim()).filter(Boolean);
        summary = [...new Set(currentTitles)].join('。') || title;
      } else summary = `形成 ${decs.length} 项决议，承接 ${cmts.length} 项承诺`;
    } else {
      summary = tens[0]?.summary || (qs.length > 0 ? `存在 ${qs.length} 项待澄清问题` : title);
    }

    const tagSet = new Set<string>();
    for (const m of members) for (const eid of m.entities) if (entityNames.has(eid)) tagSet.add(entityNames.get(eid)!);
    for (const j of jdgs) if (j.domain) tagSet.add(j.domain);

    const backgroundFacts = asms
      .sort((a, b) => {
        const s = (x: RawAssumptionRow) => (x.state === 'confirmed' ? 10 : 0) + (x.grade === 'A' ? 4 : x.grade === 'B' ? 2 : 0);
        return s(b) - s(a);
      })
      .map((a) => ({
        id: a.id, text: a.text, kind: 'assumption' as 'assumption' | 'fact',
        grade: a.grade ?? null, state: a.state ?? null, anchors: toAnchors(a.anchor_turns),
        ...summaryMarks(a),
      }))
      .concat(clms.map((k) => ({
        id: k.id, text: k.text, kind: 'fact' as const, grade: null, state: null,
        anchors: toAnchors(k.anchor_turns), speakerName: k.speaker_name ?? null,
        ...summaryMarks(k),
      })));

    const formattedDecisions = decs.map((d, dIdx) => ({
      id: d.id, title: d.title, rationale: d.rationale ?? null,
      proposerName: d.proposer_name ?? null, proposerPersonId: d.proposer_person_id ?? null,
      isCurrent: d.is_current !== false, needsReview: Boolean(d.needs_review),
      reviewReason: d.review_reason ?? null, weakestAssumptionGrade: d.weakest_assumption_grade ?? null,
      displayState: formatDecisionDisplayState(d),
      proposedRelationCount: Number(d.proposed_relation_count ?? 0),
      anchors: toAnchors(d.anchor_turns), meetingId: d.meeting_id ?? null,
      ...summaryMarks(d),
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

    for (const st of sts) {
      (ensurePerson(st.person_id, st.person_name).statements ??= []).push({
        id: st.id, text: st.text, stance: st.stance, reported: Boolean(st.reported), anchors: toAnchors(st.anchor_turns),
      });
    }
    for (const d of decs) if ((d.proposer_person_id || d.proposer_name) && d.origin !== 'summary') {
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
    // 纪要补充不是会上发言，不进各方立场
    for (const q of qs) if ((q.owner_person_id || q.owner_name) && q.origin !== 'summary') {
      const source = questionAnchorMeeting(q);
      const local = source && (input.targetKind !== 'meeting' || source === input.targetId);
      ensurePerson(q.owner_person_id, q.owner_name).openQuestions.push({ id: q.id, text: q.text, status: q.status, anchors: local ? toAnchors(q.anchor_turns) : [] });
    }
    // 承诺是分工不是立场：纪要补充的承诺也挂到负责人名下（带标记），否则没有决议的议程卡上看不到
    for (const c of cmts) {
      ensurePerson(c.person_id, c.owner_name ?? c.raw_name).progress.push({
        id: c.id, text: c.text, state: c.state,
        progress: c.progress == null ? null : Number(c.progress), unowned: Boolean(c.unowned ?? !c.person_id),
        ...summaryMarks(c),
      });
    }
    const stances = [...stanceMap.values()].map((s) => {
      const explicit = stanceFromStatements(s.statements ?? []);
      if (explicit) { s.stance = explicit; return s; }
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
        ...summaryMarks(q),
      };
    });
    const formattedRisks = risks.map((r) => ({
      id: r.id, text: r.text, severity: r.severity ?? null,
      heat: r.heat == null ? null : Number(r.heat), trend: r.trend ?? null,
      hasAction: Boolean(r.has_action), proposedRelationCount: Number(r.proposed_relation_count ?? 0),
      anchors: toAnchors(r.anchor_turns),
      ...summaryMarks(r),
    }));

    const formattedTensions = tens.map((t) => ({
      id: t.id, topic: t.topic ?? '', summary: t.summary ?? null,
      intensity: t.intensity == null ? null : Number(t.intensity),
      parties: (t.between_names ?? []).filter((x): x is string => !!x),
      anchors: input.targetKind === 'meeting' && t.meeting_id && t.meeting_id !== input.targetId ? [] : tensionAnchors(t),
    }));
    const unattributed = [
      ...jdgs.filter((j) => !j.author_person_id && !j.author_name)
        .map((j) => ({ id: j.id, text: j.text, kind: 'judgment' as const, anchors: toAnchors(j.anchor_turns) })),
      ...cfs.filter((cf) => !cf.rejected_by_person_id && !cf.rejected_by_name)
        .map((cf) => ({ id: cf.id, text: cf.rejected_path, kind: 'counterfactual' as const, anchors: toAnchors(cf.anchor_turns) })),
    ];
    const topicRows: ViewMetaRowLike[] = [...decs, ...cmts, ...asms, ...qs, ...risks, ...jdgs, ...tens, ...cfs, ...clms, ...sts];
    const proposedRelationCount = topicRows.reduce((s, r) => s + Number(r.proposed_relation_count ?? 0), 0);
    const unownedCount = cmts.filter((c) => Boolean(c.unowned ?? !c.person_id)).length;
    const anchors = Array.from(new Set([
      ...backgroundFacts.flatMap((x) => x.anchors),
      ...formattedDecisions.flatMap((x) => [...x.anchors, ...x.commitments.flatMap((c) => c.anchors)]),
      ...formattedQuestions.flatMap(x => input.targetKind === 'meeting' && x.meetingId && x.meetingId !== input.targetId ? [] : x.anchors),
      ...formattedRisks.flatMap((x) => x.anchors),
      ...tens.filter(t => input.targetKind === 'meeting' && t.meeting_id === input.targetId).flatMap(t => toAnchors(t.anchor_turns)),
      ...stances.flatMap((s) => s.positions.flatMap((p) => p.anchors)),
      ...(input.targetKind === 'meeting' ? [...cmts, ...jdgs, ...cfs, ...clms, ...sts].flatMap(row => toAnchors(row.anchor_turns)) : []),
    ])).sort((a, b) => a - b);

    topics.push({
      ...(sourceEvidenceByNode && { sourceEvidence: members.flatMap(m => sourceEvidenceByNode.get(m.key) ?? []) }),
      id: group.kind === 'cluster' ? `topic-${idx}-${root.slice(0, 12)}` : group.agendaItemId ? `agenda-${group.agendaItemId}` : `topic-other-${idx}`,
      kind: group.kind,
      agendaItemId: group.agendaItemId,
      minor: group.kind === 'agenda' && members.length <= 2 && decs.length === 0 && sts.length === 0 && tens.length === 0,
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
      tensions: formattedTensions,
      unattributed,
      risks: formattedRisks,
      anchors,
      proposedRelationCount,
      unownedCount,
      meta: buildViewMeta(topicRows, { quoteHitRate: input.quoteHitRate, forceDegraded: input.forceDegraded }),
    });
  }

  // 议程项按会上顺序；「其他」放最后；旧聚类按重要度排序
  if (!agenda) topics.sort((a, b) => {
    if ((a.kind === 'other') !== (b.kind === 'other')) return a.kind === 'other' ? 1 : -1;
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
