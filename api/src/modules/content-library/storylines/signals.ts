// storylines/signals.ts — 故事线「会议信号」成员（meeting_signal）的注册表（纯常量，无 DB）
//
// 一类成员 + 子类型，而不是每类信号各建一种成员类型：会议侧的子维度还在增加，一种类型加子类型改动面最小。
// - signalType 存在 content_storyline_members.event 里，读取时以候选/事件为准。
// - 风险（mn_risks）是 scope 级聚合，没有会议与日期，不能作为带日期的证据成员，故不在清单里。
// - 来源表在 meeting-notes 模块；这里只读。表名来自封闭清单，可直接拼进 SQL；工作区隔离一律经会议。
import type { MemberSourceKind } from './engine.js';

export const SIGNAL_TYPES = ['decision', 'assumption', 'tension', 'judgment', 'commitment', 'counterfactual'] as const;
export type SignalType = (typeof SIGNAL_TYPES)[number];

export const SIGNAL_TYPE_LABEL: Record<SignalType, string> = {
  decision: '决议',
  assumption: '假设',
  tension: '张力',
  judgment: '可复用判断',
  commitment: '承诺',
  counterfactual: '反事实',
};

export interface SignalSource {
  /** meeting-notes 的来源表（只读） */
  table: string;
  /** 会议列：可复用判断是 abstracted_from_meeting_id；张力的该列是文本型，比较时两边都转 text */
  meeting: string;
  /** 正文列，按先后拼接成标题/匹配文本 */
  text: string[];
  /** 表上有 node_status 列（可撤销）；张力表没有 */
  lifecycle: boolean;
  /** 信号自身的分组列（决议 / 假设 / 张力有）；没有的只能经会议找分组 */
  scope: string | null;
  /** 有效性过滤（原样拼在 WHERE 后）：已被后续决议取代的决议不进候选 */
  valid?: string;
}

export const SIGNAL_SOURCE: Record<SignalType, SignalSource> = {
  decision: { table: 'mn_decisions', meeting: 'meeting_id', text: ['title', 'rationale'], lifecycle: true, scope: 'scope_id', valid: 'x.is_current IS NOT FALSE' },
  assumption: { table: 'mn_assumptions', meeting: 'meeting_id', text: ['text'], lifecycle: true, scope: 'scope_id' },
  tension: { table: 'mn_tensions', meeting: 'meeting_id', text: ['topic', 'summary'], lifecycle: false, scope: 'scope_id' },
  judgment: { table: 'mn_judgments', meeting: 'abstracted_from_meeting_id', text: ['text'], lifecycle: true, scope: null },
  commitment: { table: 'mn_commitments', meeting: 'meeting_id', text: ['text'], lifecycle: true, scope: null },
  counterfactual: { table: 'mn_counterfactuals', meeting: 'meeting_id', text: ['rejected_path', 'tracking_note'], lifecycle: true, scope: null },
};

export function isSignalType(value: unknown): value is SignalType {
  return typeof value === 'string' && (SIGNAL_TYPES as readonly string[]).includes(value);
}

export const signalLabel = (signalType: unknown) =>
  isSignalType(signalType) ? SIGNAL_TYPE_LABEL[signalType] : '会议信号';

/** 线摘要里的分节：结论类进 conclusions，判断类进 judgments，待核验类进 checks。 */
export type SignalSummarySection = 'judgments' | 'conclusions' | 'checks';
export const SIGNAL_SUMMARY: Record<SignalType, { section: SignalSummarySection; label: string }> = {
  decision: { section: 'conclusions', label: '会议决议' },
  assumption: { section: 'checks', label: '会议假设' },
  tension: { section: 'conclusions', label: '会议张力' },
  judgment: { section: 'judgments', label: '可复用判断' },
  commitment: { section: 'checks', label: '会议承诺' },
  counterfactual: { section: 'judgments', label: '反事实' },
};

/** 可作为候选（进入归线漏斗）的成员类型；meeting 只来自旧 lineage 链，不进候选。 */
export const CANDIDATE_KINDS = ['document', 'meeting_question', 'discussion', 'meeting_signal'] as const;
export type CandidateKind = (typeof CANDIDATE_KINDS)[number];
export const isCandidateKind = (value: unknown): value is CandidateKind =>
  typeof value === 'string' && (CANDIDATE_KINDS as readonly string[]).includes(value);

/**
 * 工作区开关 workspaces.settings->'contentLibraryQuality'->'storylineSignals'：
 * 未设置 = 不加载信号候选（已写入的信号成员只是隐藏，不删）；true = 全部六类；对象 = 只开值为 true 的已知类型。
 */
export function signalTypesEnabled(value: unknown): SignalType[] {
  if (value === true) return [...SIGNAL_TYPES];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return SIGNAL_TYPES.filter((type) => (value as Record<string, unknown>)[type] === true);
}

/** 按成员类型判断它是否从 assets 表取详情；会议信号与会议问题都不走资产。 */
export const isAssetKind = (kind: MemberSourceKind | string) => kind === 'document' || kind === 'discussion';
