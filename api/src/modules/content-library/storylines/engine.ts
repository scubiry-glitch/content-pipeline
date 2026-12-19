// storylines/engine.ts — 故事线合并护栏（纯函数，ADR-006 P4.4）
//
// 护栏：
//   1. 确定性 relabel：自动标签取同一身份键下字典序最小的原文；人工命名（manual）永不覆盖。
//   2. 成员只增不减：重算只做并集，没有新证据不会移除成员；pinned 成员的事件不被替换。
//      唯一例外：同一场会议的多份文档被映射到规范会议时（remapStorylineMeetings），改写会议 id 并合并重复成员——是更正身份，不是删证据。
//   3. 乱序 / 重放得到相同结果：成员按 (at, 角色序, 来源, 决策) 排序，同键取最早事件。
//   4. 防碎线：身份键做 NFKC + 空白折叠 + 小写；同义但文字不同的议题由 semanticMerge.ts 按 scope 合并
//      （LLM 分组、代码校验、缓存），合并线身份键为 sem:<锚点问题 id>，被吸收的单条线标 merged_into、不删除。
//   5. 真异质桶：身份键包含 workspace 与 scope，同名异义（不同 scope / 工作区）各自成线。

export type HealthState = 'alive' | 'endangered' | 'dead';
/** Legacy meeting events use the meeting ID. Atomic questions and meeting signals use their own durable IDs. */
export type MemberSourceKind = 'meeting' | 'meeting_question' | 'document' | 'discussion' | 'meeting_signal';

export interface StorylineMember {
  sourceKind: MemberSourceKind;
  sourceId: string;
  role: string;
  decisionId: string | null;
  at: string | null;
  /** 原始事件 JSON（meeting 成员即旧 lineage_chain 的元素） */
  event: Record<string, unknown>;
  pinned: boolean;
}

export interface StorylineState {
  label: string;
  labelSource: 'auto' | 'manual';
  birthMeetingId: string | null;
  healthState: HealthState;
  lastActiveAt: string | null;
  mentionCount: number;
  members: StorylineMember[];
}

export interface LineageChainEvent {
  meeting_id: string;
  role: string;
  at?: string | null;
  decision_id?: string | null;
  [k: string]: unknown;
}

export interface TopicLineageInput {
  topic: string;
  birthMeetingId: string | null;
  healthState: HealthState;
  lastActiveAt: string | null;
  chain: LineageChainEvent[];
  mentionCount: number;
  /** 开放问题、文档、讨论等独立证据（只在同一身份键下归入） */
  extraMembers?: StorylineMember[];
  /** Rule-backed lines follow this confirmed registry topic unless the assignment was edited manually. */
  confirmedTopicId?: string;
  /** 来源开放问题 id（语义合并用） */
  sourceQuestionId?: string;
  /** 显式身份键（语义合并线：sem:<锚点问题 id>）；缺省为 topicKey(topic) */
  identityKey?: string;
  /** 本线吸收的其他线的身份键（写入后把它们标 merged_into） */
  absorbs?: string[];
}

const ROLE_RANK: Record<string, number> = { birth: 0, mention: 1, decision: 2, death: 3 };
const HEALTH_RANK: Record<HealthState, number> = { alive: 0, endangered: 1, dead: 2 };

export function topicKey(topic: string): string {
  return String(topic ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase().slice(0, 200);
}

export function memberKey(m: Pick<StorylineMember, 'sourceKind' | 'sourceId' | 'role' | 'decisionId'>): string {
  return [m.sourceKind, m.sourceId, m.role, m.decisionId ?? ''].join('|');
}

export function chainToMembers(chain: LineageChainEvent[]): StorylineMember[] {
  return (chain ?? [])
    .filter((e) => e && e.meeting_id)
    .map((e) => ({
      sourceKind: 'meeting' as const,
      sourceId: String(e.meeting_id),
      role: String(e.role ?? 'mention'),
      decisionId: e.decision_id ? String(e.decision_id) : null,
      at: e.at ? String(e.at) : null,
      event: { ...e },
      pinned: false,
    }));
}

function compareMembers(a: StorylineMember, b: StorylineMember): number {
  const ta = a.at ? Date.parse(a.at) : Number.POSITIVE_INFINITY;
  const tb = b.at ? Date.parse(b.at) : Number.POSITIVE_INFINITY;
  if (ta !== tb) return ta < tb ? -1 : 1;
  const ra = ROLE_RANK[a.role] ?? 9;
  const rb = ROLE_RANK[b.role] ?? 9;
  if (ra !== rb) return ra - rb;
  const ka = memberKey(a);
  const kb = memberKey(b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

/** 同键两条事件取确定的一条：pinned 优先，其次更早的 at，再按 JSON 字典序 */
function pickMember(a: StorylineMember, b: StorylineMember): StorylineMember {
  if (a.pinned !== b.pinned) return a.pinned ? a : b;
  const ta = a.at ? Date.parse(a.at) : Number.POSITIVE_INFINITY;
  const tb = b.at ? Date.parse(b.at) : Number.POSITIVE_INFINITY;
  if (ta !== tb) return ta < tb ? a : b;
  return JSON.stringify(a.event) <= JSON.stringify(b.event) ? a : b;
}

export function unionMembers(...lists: StorylineMember[][]): StorylineMember[] {
  const byKey = new Map<string, StorylineMember>();
  for (const list of lists) {
    for (const m of list) {
      const k = memberKey(m);
      const prev = byKey.get(k);
      byKey.set(k, prev ? pickMember(prev, m) : m);
    }
  }
  return [...byKey.values()].sort(compareMembers);
}

function maxIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

function pickHealth(existing: StorylineState, incoming: TopicLineageInput): HealthState {
  const te = existing.lastActiveAt ? Date.parse(existing.lastActiveAt) : Number.NEGATIVE_INFINITY;
  const ti = incoming.lastActiveAt ? Date.parse(incoming.lastActiveAt) : Number.NEGATIVE_INFINITY;
  if (ti > te) return incoming.healthState;
  if (ti < te) return existing.healthState;
  return HEALTH_RANK[incoming.healthState] >= HEALTH_RANK[existing.healthState]
    ? incoming.healthState
    : existing.healthState;
}

export function mergeStoryline(existing: StorylineState | null, incoming: TopicLineageInput): StorylineState {
  const incomingMembers = unionMembers(chainToMembers(incoming.chain), incoming.extraMembers ?? []);
  // The first routing decision belongs to the original event. A replay cannot reconstruct it.
  const originals = new Map(existing?.members.filter(m => m.event.routeId).map(m => [memberKey(m),m]));
  const members = unionMembers(existing?.members ?? [], incomingMembers.map(m => {
    const prior = originals.get(memberKey(m));
    return prior && m.event.routing && m.event.routeId === prior.event.routeId
      ? { ...m, event: prior.event } : m;
  }));
  const meetings = new Set(members.filter((m) => m.sourceKind === 'meeting').map((m) => m.sourceId));
  const births = members.filter((m) => m.sourceKind === 'meeting' && m.role === 'birth');
  const rawLabel = String(incoming.topic ?? '').trim().slice(0, 200);

  if (!existing) {
    return {
      label: rawLabel,
      labelSource: 'auto',
      birthMeetingId: births[0]?.sourceId ?? incoming.birthMeetingId ?? null,
      healthState: incoming.healthState,
      lastActiveAt: incoming.lastActiveAt,
      mentionCount: Math.max(incoming.mentionCount || 0, meetings.size),
      members,
    };
  }

  const label =
    existing.labelSource === 'manual'
      ? existing.label
      : [existing.label, rawLabel].filter(Boolean).sort()[0] ?? existing.label;

  return {
    label,
    labelSource: existing.labelSource,
    birthMeetingId: births[0]?.sourceId ?? existing.birthMeetingId ?? incoming.birthMeetingId ?? null,
    healthState: pickHealth(existing, incoming),
    lastActiveAt: maxIso(existing.lastActiveAt, incoming.lastActiveAt),
    mentionCount: Math.max(existing.mentionCount || 0, incoming.mentionCount || 0, meetings.size),
    members,
  };
}
