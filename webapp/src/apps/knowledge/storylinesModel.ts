// webapp/src/apps/knowledge/storylinesModel.ts
// A3.4 故事线列表（专题 / 时间流）与详情 8 视图模型
import type { GraphLineSummary } from './graphModel';
import type { KnowledgeSourceKind } from './pivotModel';

export type StorylineListMode = 'topic' | 'stream';

/** 详情页页签键（已收敛为 5 组） */
export type StorylineDetailTabKey = 'overview' | 'timeline_causal' | 'members' | 'analysis' | 'relatedDocs';

/** 旧版 8 视图的 URL 取值，仅用于深链兼容 */
export type LegacyStorylineDetailTabKey =
  | 'timeline'
  | 'causality'
  | 'fiveW2H'
  | 'consensus'
  | 'factCheck';

/** 「分析洞察」组内的子区块顺序 */
export type StorylineAnalysisSection = 'fiveW2H' | 'consensus' | 'factCheck';

export const STORYLINE_DETAIL_TABS: ReadonlyArray<{ key: StorylineDetailTabKey; label: string }> = [
  { key: 'overview', label: '总览' },
  { key: 'timeline_causal', label: '时间线与因果' },
  { key: 'members', label: '证据成员' },
  { key: 'analysis', label: '分析洞察' },
  { key: 'relatedDocs', label: '相关文档' },
];

const LEGACY_TAB_MAP: Record<string, StorylineDetailTabKey> = {
  overview: 'overview',
  timeline: 'timeline_causal',
  causality: 'timeline_causal',
  timeline_causal: 'timeline_causal',
  members: 'members',
  fiveW2H: 'analysis',
  consensus: 'analysis',
  factCheck: 'analysis',
  analysis: 'analysis',
  relatedDocs: 'relatedDocs',
};

/** 解析 URL 上的 tab：新值与旧值都接受；未知值回落到总览 */
export function parseDetailTab(tab: string | null | undefined): StorylineDetailTabKey {
  if (!tab) return 'overview';
  return LEGACY_TAB_MAP[tab] ?? 'overview';
}

/** 旧深链指向「分析洞察」组内哪个子区块（无则返回 null） */
export function analysisSectionOfTab(tab: string | null | undefined): StorylineAnalysisSection | null {
  if (tab === 'fiveW2H' || tab === 'consensus' || tab === 'factCheck') return tab;
  return null;
}

export interface StorylineMemberItem {
  parties?: Array<{ id: string; name: string; role: 'org' | 'person' }>;
  kind: KnowledgeSourceKind;
  id: string;
  title?: string;
  at?: string | null;
  origins?: string[];
  role?: string;
  pinned?: boolean;
  /** 会议信号的子类型；其他类型没有 */
  signalType?: string | null;
  meetingId?: string | null;
  turn?: number | null;
  /** 会议分组 scope：只含项目 / 相关方，服务端固定顺序（项目在前），scopeNames[0] 为主分组 */
  scopeIds?: string[];
  scopeNames?: string[];
  /** 与 scopeNames 一一对应：project = 项目，client = 相关方 */
  scopeKinds?: Array<'project' | 'client'>;
  /** 责任人显示名（会议问题的责任人、会议承诺的承诺人）；没有具名责任人的成员没有这个字段 */
  ownerName?: string;
  /** 会议问题的分类：strategic / operational / governance / analytical；其他类型没有 */
  questionCategory?: string | null;
  /** 会议问题的状态：open / assigned / chronic / resolved；其他类型没有 */
  questionStatus?: string | null;
  enrichment?: {
    fiveW2H?: Record<string, unknown>;
    factCheck?: Record<string, unknown>;
    consensusMap?: Record<string, unknown>;
  } | null;
  /** 显示层整理的结果：这条成员背后折叠了几条重复或相似问法的成员，原始数据不变 */
  merged?: MemberMergeInfo;
  /** 原日期晚于今天，已按待补日期处理 */
  dateFlag?: 'future';
}

export interface MemberMergeInfo {
  /** 类型、标题、日期完全相同的重复成员数 */
  duplicates: number;
  /** 同一天、意思相同的其他问法数 */
  similar: number;
  /** 被折叠的相似问法 / 相似表述的标题 */
  variants: string[];
  /** 被折叠成员的 kind:id，供时间线等视图把指向它们的因果边、阶段归到代表成员上 */
  foldedKeys?: string[];
  /** 会议信号跨子类型折叠时，被折叠成员的子类型（如代表是决议、另有一条承诺 → ['commitment']） */
  alsoTypes?: string[];
}

export interface StorylineOriginItem {
  key: string;
  label?: string;
  [k: string]: unknown;
}

export interface StorylineDetailData extends GraphLineSummary {
  members: StorylineMemberItem[];
  origins: StorylineOriginItem[];
}

export interface StorylineGoalView {
  line_key: string;
  goal: string;
  confirmed: boolean;
  source: 'auto' | 'manual';
  updated_at: string;
}

export interface StorylineCausalEdge {
  from: string;
  to: string;
  relation?: string;
  gapDays?: number;
  lineKey?: string;
}

/** richDetail 回退路径的边（时序推断，只有 lagDays） */
export interface StorylineRichCausalEdge {
  from: string;
  to: string;
  lagDays: number;
  basis?: string;
}

/** 统一后的因果边：UI 只渲染这一份，词汇统一为「+N天」 */
export interface UnifiedCausalEdge {
  from: string;
  to: string;
  /** 关系短语；缺失时不渲染文字 */
  relLabel: string | null;
  /** 间隔天数；无法解析时为 null */
  days: number | null;
  /** 'relation' = 门禁路径带关系词；'temporal' = 仅时序推断 */
  confidence: 'relation' | 'temporal';
}

/** 阶段（stage）只保留展示需要的四个字段，映射到脊线分节 */
export interface UnifiedStage {
  name: string;
  summary: string | null;
  at: string;
  eventIds: string[];
}

/**
 * 合并两套边数据源：优先用 getStorylineCausality（带关系词与 gapDays），
 * 仅在其为空时回退到 richDetail.causality.edges（只有 lagDays）。
 */
export function unifyCausalEdges(
  edges: readonly StorylineCausalEdge[] | null | undefined,
  richEdges: readonly StorylineRichCausalEdge[] | null | undefined,
): UnifiedCausalEdge[] {
  if (edges && edges.length > 0) {
    return edges.map((e) => ({
      from: e.from,
      to: e.to,
      relLabel: e.relation?.trim() ? e.relation.trim() : null,
      days: typeof e.gapDays === 'number' && Number.isFinite(e.gapDays) ? e.gapDays : null,
      confidence: 'relation' as const,
    }));
  }
  if (richEdges && richEdges.length > 0) {
    return richEdges.map((e) => ({
      from: e.from,
      to: e.to,
      relLabel: null,
      days: typeof e.lagDays === 'number' && Number.isFinite(e.lagDays) ? e.lagDays : null,
      confidence: 'temporal' as const,
    }));
  }
  return [];
}

/** 把 richDetail 的阶段压成展示模型；命名缺失时由调用方用序号补齐 */
export function unifyStages(
  steps: readonly { at: string; eventIds: string[]; name?: string; summary?: string }[] | null | undefined,
): UnifiedStage[] {
  if (!steps) return [];
  return steps.map((s) => ({
    name: s.name?.trim() ?? '',
    summary: s.summary?.trim() ? s.summary.trim() : null,
    at: s.at,
    eventIds: s.eventIds ?? [],
  }));
}

/**
 * `/knowledge/storylines/:key` 返回的成员不带 at，也不带会议分组；`/detail`（richDetail）的成员两者都带。
 * 旧视图的 buildMemberLookup 会合并两者；脊线（CausalSpine）按日期排期，缺了日期会整段退化为「0 条」；
 * 线泳道的「会议分组」维度读 scopeNames[0]，缺了分组会全部落进「未标注分组」；「责任人」维度读 ownerName，同理。
 * 这里按 kind:id 用 rich 的日期、分组、责任人补齐 detail 成员（只补缺，不覆盖）。
 */
type MemberScopeFields = {
  scopeIds?: string[];
  scopeNames?: string[];
  scopeKinds?: Array<'project' | 'client'>;
  ownerName?: string;
  questionCategory?: string | null;
  questionStatus?: string | null;
  signalType?: string | null;
};
export function mergeMemberDates<M extends { kind: string; id: string; at?: string | null } & MemberScopeFields>(
  members: readonly M[],
  richMembers: readonly ({ kind: string; id: string; at?: string | null } & MemberScopeFields)[] | null | undefined,
): M[] {
  const rich = new Map<string, { at?: string | null } & MemberScopeFields>();
  for (const m of richMembers ?? []) rich.set(`${m.kind}:${m.id}`, m);
  if (rich.size === 0) return [...members];
  return members.map((m) => {
    const r = rich.get(`${m.kind}:${m.id}`);
    if (!r) return m;
    const next = { ...m };
    if (!m.at && r.at) next.at = r.at;
    if (!m.scopeNames?.length && r.scopeNames?.length) {
      next.scopeIds = r.scopeIds;
      next.scopeNames = r.scopeNames;
      next.scopeKinds = r.scopeKinds;
    }
    if (!m.ownerName && r.ownerName) next.ownerName = r.ownerName;
    if (!m.questionCategory && r.questionCategory) next.questionCategory = r.questionCategory;
    if (!m.questionStatus && r.questionStatus) next.questionStatus = r.questionStatus;
    // 线详情的轻量列表不带信号子类型：不补的话泳道认不出决议 / 承诺，全落进「认识」
    if (!m.signalType && r.signalType) next.signalType = r.signalType;
    return next;
  });
}

export interface ClassifiedCausalEdge extends UnifiedCausalEdge {
  isMainPath: boolean;
}

export interface CausalTopology {
  /** chain = 每个节点 in/out ≤ 1；mesh = 分叉+汇入 > 6 或节点 > 12 */
  kind: 'chain' | 'branchy' | 'mesh';
  /** 主链节点序列（起点→终点） */
  mainPath: string[];
  /** 已排除环/时序违例后的 DAG 边 */
  edges: ClassifiedCausalEdge[];
  /** 成环或 from.at > to.at 的边：不进拓扑图，单独列出 */
  cycleEdges: ClassifiedCausalEdge[];
  mergeCount: number;
  branchCount: number;
  nodeCount: number;
  /** 节点 → 拓扑层（最长路径深度），分层渲染用 */
  layerOf: Record<string, number>;
}

const EMPTY_TOPOLOGY: CausalTopology = {
  kind: 'chain',
  mainPath: [],
  edges: [],
  cycleEdges: [],
  mergeCount: 0,
  branchCount: 0,
  nodeCount: 0,
  layerOf: {},
};

/**
 * 拓扑分类：因果结构是 DAG，不能假定单链。
 * 主链 = 起点入度 0、终点出度 0 的最长路径（按节点数，平局取累计天数更长者）。
 */
export function classifyCausalTopology(
  edges: readonly UnifiedCausalEdge[],
  nodeAt?: (id: string) => string | null,
): CausalTopology {
  if (edges.length === 0) return EMPTY_TOPOLOGY;

  const ms = (id: string): number | null => {
    const at = nodeAt?.(id);
    if (!at) return null;
    const t = Date.parse(at);
    return Number.isFinite(t) ? t : null;
  };

  // 1. 时序违例：from 晚于 to 的边不可信，剔出拓扑图
  const ok: ClassifiedCausalEdge[] = [];
  const bad: ClassifiedCausalEdge[] = [];
  for (const e of edges) {
    const tf = ms(e.from);
    const tt = ms(e.to);
    (tf !== null && tt !== null && tf > tt ? bad : ok).push({ ...e, isMainPath: false });
  }

  // 2. Kahn 拓扑排序，剩下的节点在环上
  const nodes = new Set<string>();
  const inDeg = new Map<string, number>();
  const outDeg = new Map<string, number>();
  for (const e of ok) {
    nodes.add(e.from);
    nodes.add(e.to);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
    outDeg.set(e.from, (outDeg.get(e.from) ?? 0) + 1);
  }
  const remaining = new Map(inDeg);
  const queue: string[] = [];
  for (const n of nodes) if ((remaining.get(n) ?? 0) === 0) queue.push(n);
  const order: string[] = [];
  while (queue.length > 0) {
    const u = queue.shift()!;
    order.push(u);
    for (const e of ok) {
      if (e.from !== u) continue;
      const left = (remaining.get(e.to) ?? 0) - 1;
      remaining.set(e.to, left);
      if (left === 0) queue.push(e.to);
    }
  }
  const inCycle = new Set<string>();
  for (const n of nodes) if ((remaining.get(n) ?? 0) > 0) inCycle.add(n);

  const dag: ClassifiedCausalEdge[] = [];
  for (const e of ok) {
    if (inCycle.has(e.from) && inCycle.has(e.to)) bad.push(e);
    else dag.push(e);
  }

  if (bad.length > 0) {
    // 成环或时序违例的边不进拓扑图：留痕便于排查，UI 侧在「待复核」区展示
    console.warn(
      `[classifyCausalTopology] ${bad.length} 条因果边因成环或时序违例被排除出拓扑图`,
      bad,
    );
  }

  if (dag.length === 0) {
    return { ...EMPTY_TOPOLOGY, cycleEdges: bad };
  }

  // 3. 分层：最长路径深度
  const layerOf: Record<string, number> = {};
  for (const n of order) layerOf[n] = 0;
  for (const u of order) {
    for (const e of dag) {
      if (e.from !== u) continue;
      const next = layerOf[u] + 1;
      if ((layerOf[e.to] ?? 0) < next) layerOf[e.to] = next;
    }
  }

  // 4. 主链：节点数最多，平局取累计天数更长
  const best = new Map<string, { count: number; days: number; prev: string | null }>();
  for (const n of order) best.set(n, { count: 1, days: 0, prev: null });
  for (const u of order) {
    const bu = best.get(u)!;
    for (const e of dag) {
      if (e.from !== u) continue;
      const cand = { count: bu.count + 1, days: bu.days + (e.days ?? 0), prev: u };
      const cur = best.get(e.to);
      if (!cur || cand.count > cur.count || (cand.count === cur.count && cand.days > cur.days)) {
        best.set(e.to, cand);
      }
    }
  }
  let endNode: string | null = null;
  let endScore = { count: 0, days: -1 };
  for (const n of nodes) {
    const b = best.get(n);
    if (!b) continue;
    // 终点要求出度为 0；拓扑图被环剔除后允许回退到任意最优点
    if ((outDeg.get(n) ?? 0) > 0) continue;
    if (b.count > endScore.count || (b.count === endScore.count && b.days > endScore.days)) {
      endNode = n;
      endScore = { count: b.count, days: b.days };
    }
  }
  if (!endNode) {
    for (const n of nodes) {
      const b = best.get(n);
      if (!b) continue;
      if (b.count > endScore.count || (b.count === endScore.count && b.days > endScore.days)) {
        endNode = n;
        endScore = { count: b.count, days: b.days };
      }
    }
  }
  const mainPath: string[] = [];
  let cursor = endNode;
  const guard = new Set<string>();
  while (cursor && !guard.has(cursor)) {
    guard.add(cursor);
    mainPath.unshift(cursor);
    cursor = best.get(cursor)?.prev ?? null;
  }
  const onMain = new Set<string>();
  for (let i = 0; i + 1 < mainPath.length; i += 1) onMain.add(`${mainPath[i]}\u0000${mainPath[i + 1]}`);
  for (const e of dag) e.isMainPath = onMain.has(`${e.from}\u0000${e.to}`);

  let mergeCount = 0;
  let branchCount = 0;
  for (const n of nodes) {
    if ((inDeg.get(n) ?? 0) > 1) mergeCount += 1;
    if ((outDeg.get(n) ?? 0) > 1) branchCount += 1;
  }
  const nodeCount = nodes.size;
  const kind: CausalTopology['kind'] =
    mergeCount === 0 && branchCount === 0
      ? 'chain'
      : mergeCount + branchCount > 6 || nodeCount > 12
        ? 'mesh'
        : 'branchy';

  return { kind, mainPath, edges: dag, cycleEdges: bad, mergeCount, branchCount, nodeCount, layerOf };
}

export interface StorylineConsensusItem {
  topic?: string;
  stance?: string;
  summary?: string;
  source?: string;
}

const STREAM_PRIORITY: Record<string, number> = {
  active: 0,
  new: 1,
  okr_candidate: 2,
  anchor_candidate: 3,
  dirty: 4,
  split_review: 5,
  stable: 6,
  archived: 7,
};

export function sortStorylines(lines: readonly GraphLineSummary[], mode: StorylineListMode): GraphLineSummary[] {
  return [...lines].sort((a, b) => {
    if (mode === 'stream') {
      const pa = STREAM_PRIORITY[a.status] ?? 9;
      const pb = STREAM_PRIORITY[b.status] ?? 9;
      if (pa !== pb) return pa - pb;
      if (b.memberCount !== a.memberCount) return b.memberCount - a.memberCount;
      return b.signal.score5 - a.signal.score5;
    }
    // 专题模式：达标与高分厚证据优先
    if (a.content.qualified !== b.content.qualified) return a.content.qualified ? -1 : 1;
    if (b.signal.score5 !== a.signal.score5) return b.signal.score5 - a.signal.score5;
    if (b.memberCount !== a.memberCount) return b.memberCount - a.memberCount;
    return a.label.localeCompare(b.label, 'zh');
  });
}

export function sortStorylineMembersByTime(members: readonly StorylineMemberItem[]): StorylineMemberItem[] {
  return [...members].sort((a, b) => {
    const ta = a.at ? Date.parse(a.at) : Number.POSITIVE_INFINITY;
    const tb = b.at ? Date.parse(b.at) : Number.POSITIVE_INFINITY;
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });
}

// ---- 故事线工作区：左栏索引（主体 → 目标组 → 线） ----

export interface StorylineIndexEntry {
  key: string;
  label: string;
  memberCount: number;
  status: string;
}

export interface StorylineIndexObjectiveGroup {
  label: string;
  entries: StorylineIndexEntry[];
}

export interface StorylineIndexSubjectGroup {
  subject: string;
  total: number;
  directEntries: StorylineIndexEntry[];
  objectiveGroups: StorylineIndexObjectiveGroup[];
}

const OBJECTIVE_LABEL_RE = /^(总览|O\d+)/;

/**
 * 解析线名的目标层前缀：公共事务线命名带 OKR 层级
 * 「O1 房+人 · KR1 南京保租房」→「O1 房+人」，「总览·关键节点」→「总览」；普通线名 → null。
 */
export function parseObjectiveLabel(label: string): string | null {
  const idx = label.indexOf('·');
  if (idx <= 0) return null;
  const head = label.slice(0, idx).trim();
  return OBJECTIVE_LABEL_RE.test(head) ? head : null;
}

/**
 * 线在左栏的二级分组：优先用看板路由的 conceptGroup（原看板二级目录，如「消费贷」「O1 房+人」），
 * 分组名与线名或主体相同（单线目录）时不分组；没有 conceptGroup 时退回线名的目标前缀。
 */
export function indexGroupOf(card: { label: string; subjectNames: string[]; conceptGroup?: string | null }): string | null {
  const group = card.conceptGroup?.trim();
  if (group && group !== card.label.trim() && group !== (card.subjectNames[0] ?? '')) return group;
  return parseObjectiveLabel(card.label);
}

/** 分组排序：含「总览」的置顶，其次 O 组按序号，其余按证据总量降序。 */
const groupRank = (label: string) => (label.includes('总览') ? 0 : OBJECTIVE_LABEL_RE.test(label) ? 1 : 2);
const groupTotal = (og: StorylineIndexObjectiveGroup) => og.entries.reduce((n, e) => n + e.memberCount, 0);

/** 左栏索引分组：主体按证据总量降序；主体内按二级分组再分组（见 indexGroupOf），组内按证据数降序。 */
export function buildStorylineIndex(
  cards: readonly {
    key: string;
    label: string;
    subjectNames: string[];
    memberCount: number;
    status: string;
    conceptGroup?: string | null;
  }[],
): StorylineIndexSubjectGroup[] {
  const bySubject = new Map<string, StorylineIndexSubjectGroup>();
  for (const card of cards) {
    const subject = card.subjectNames[0] ?? '未归属';
    let group = bySubject.get(subject);
    if (!group) {
      group = { subject, total: 0, directEntries: [], objectiveGroups: [] };
      bySubject.set(subject, group);
    }
    group.total += card.memberCount;
    const entry: StorylineIndexEntry = {
      key: card.key,
      label: card.label,
      memberCount: card.memberCount,
      status: card.status,
    };
    const objective = indexGroupOf(card);
    if (objective) {
      let og = group.objectiveGroups.find((x) => x.label === objective);
      if (!og) {
        og = { label: objective, entries: [] };
        group.objectiveGroups.push(og);
      }
      og.entries.push(entry);
    } else {
      group.directEntries.push(entry);
    }
  }
  const groups = [...bySubject.values()];
  const byCount = (a: StorylineIndexEntry, b: StorylineIndexEntry) => b.memberCount - a.memberCount;
  for (const group of groups) {
    group.directEntries.sort(byCount);
    for (const og of group.objectiveGroups) og.entries.sort(byCount);
    group.objectiveGroups.sort((a, b) => {
      const ra = groupRank(a.label),
        rb = groupRank(b.label);
      if (ra !== rb) return ra - rb;
      if (ra === 2) return groupTotal(b) - groupTotal(a) || a.label.localeCompare(b.label, 'zh');
      return a.label.localeCompare(b.label, 'zh');
    });
  }
  return groups.sort((a, b) => b.total - a.total);
}

// ---- 线级 AI 综述（A4.2 synthesize）与分析段的合并 ----

/** POST /storylines/:key/synthesize 返回中分析段关心的字段 */
export interface StorylineSynthesisView {
  judgment: string;
  conclusions: string[];
  keyFacts: string[];
  fiveW2H: Record<string, string>;
  factCheck: { claims: Array<{ claim: string; status: string }> };
  consensus: { agreements: string[]; divergences: string[] };
  source: string;
}

export interface MergedAnalysis {
  tensions: string[];
  consensus: string[];
  divergence: string[];
  claims: Array<{ claim: string; status: string; evidence?: string }>;
  fiveW2H: Record<string, string> | undefined;
}

function dedupe(items: readonly string[]): string[] {
  return [...new Set(items.map((s) => s.trim()).filter(Boolean))];
}

/**
 * 线级 AI 综述优先、成员级聚合补充。
 * 综述无「张力」概念：张力区仍用成员级 tensions；综述 divergences 只归分歧列（避免置顶重复）；
 * 综述 conclusions 语义与共识（跨源一致）相近，并入共识列首部；claim 与 5W2H 综述优先、聚合去重补充。
 */
export function mergeSynthesisAnalysis(
  synthesis: StorylineSynthesisView | null | undefined,
  analyses: ReadonlyArray<{
    tensions?: string[];
    consensus?: string[];
    divergence?: string[];
    claims?: Array<{ claim: string; status: string; evidence?: string }>;
    fiveW2H?: Record<string, string>;
  }>,
): MergedAnalysis {
  const memberTensions = dedupe(analyses.flatMap((a) => a.tensions ?? []));
  const memberConsensus = dedupe(analyses.flatMap((a) => a.consensus ?? []));
  const memberDivergence = dedupe(analyses.flatMap((a) => a.divergence ?? []));
  const memberClaims = analyses.flatMap((a) => a.claims ?? []);
  const memberFiveW2H = analyses.find((a) => Object.keys(a.fiveW2H ?? {}).length > 0)?.fiveW2H;

  if (!synthesis) {
    return {
      tensions: memberTensions,
      consensus: memberConsensus,
      divergence: memberDivergence,
      claims: memberClaims,
      fiveW2H: memberFiveW2H,
    };
  }

  const seenClaims = new Set<string>();
  const claims: MergedAnalysis['claims'] = [];
  for (const c of [...synthesis.factCheck.claims, ...memberClaims]) {
    const text = (c.claim || '').trim();
    if (!text || seenClaims.has(text)) continue;
    seenClaims.add(text);
    claims.push(c);
  }

  return {
    tensions: memberTensions,
    consensus: dedupe([...synthesis.conclusions, ...(synthesis.consensus?.agreements ?? []), ...memberConsensus]),
    divergence: dedupe([...(synthesis.consensus?.divergences ?? []), ...memberDivergence]),
    claims,
    fiveW2H:
      synthesis.fiveW2H && Object.keys(synthesis.fiveW2H).length > 0 ? synthesis.fiveW2H : memberFiveW2H,
  };
}
