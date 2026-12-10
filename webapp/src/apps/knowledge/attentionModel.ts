// webapp/src/apps/knowledge/attentionModel.ts
// A3.8 战略注意力矩阵：接口类型与纯展示逻辑。判定（热点 / 冷却 / 休眠）以后端为准，这里只负责呈现。
import type { KnowledgeSourceKind } from './pivotModel';

export type AttentionTrend = 'rising' | 'falling' | 'flat' | 'idle';
export type AttentionFlag = 'hot' | 'cooling' | 'dormant' | 'date_anomaly';
export type AttentionMixKey =
  | 'decision'
  | 'commitment'
  | 'assumption'
  | 'tension'
  | 'judgment'
  | 'counterfactual'
  | 'meeting_question'
  | 'document'
  | 'discussion';
export type AttentionMix = Partial<Record<AttentionMixKey, number>>;

export interface AttentionWeek {
  start: string;
  end: string;
}

export interface AttentionStats {
  weekly: number[];
  total: number;
  last30: number;
  prev30: number;
  last90: number;
  lastAt: string | null;
  daysSinceLast: number | null;
  trend: AttentionTrend;
  future: number;
  undated: number;
}

export interface AttentionLine extends AttentionStats {
  key: string;
  label: string;
  groupId: string | null;
  status: string;
  dimension: string | null;
  goal: string | null;
  okr: boolean;
  contentReady: boolean;
  mix: AttentionMix[];
  recentMix: AttentionMix;
  flags: AttentionFlag[];
}

export interface AttentionGroup extends AttentionStats {
  id: string | null;
  name: string;
  axis: string | null;
  flagged: number;
  lines: AttentionLine[];
}

export interface AttentionData {
  now: string;
  weeks: AttentionWeek[];
  groups: AttentionGroup[];
  unrouted: AttentionStats & { recentMix: AttentionMix };
  summary: {
    lines: number;
    hot: Array<{ key: string; label: string }>;
    cooling: Array<{ key: string; label: string }>;
    dormant: Array<{ key: string; label: string }>;
    dateAnomaly: Array<{ key: string; label: string }>;
    last30: { routed: number; unrouted: number };
  };
  rules: { coolingMinTotal: number; dormantDays: number; hotMinLast30: number; hotTop: number };
}

export interface AttentionEvidence {
  total: number;
  items: Array<{ id: string; kind: KnowledgeSourceKind; title: string; at: string | null; signalType: string | null }>;
}

/** 下钻目标：一条线、一个分组或未挂线材料；week 为 null 表示不限周。 */
export type AttentionTarget =
  | { kind: 'line'; key: string; label: string; week: number | null }
  | { kind: 'group'; id: string; label: string; week: number | null }
  | { kind: 'unrouted'; label: string; week: number | null };

export const FLAG_LABEL: Record<AttentionFlag, string> = {
  hot: '热点',
  cooling: '冷却',
  dormant: '休眠',
  date_anomaly: '日期异常',
};

export const TREND_LABEL: Record<AttentionTrend, { glyph: string; text: string }> = {
  rising: { glyph: '↑', text: '升温' },
  falling: { glyph: '↓', text: '降温' },
  flat: { glyph: '→', text: '持平' },
  idle: { glyph: '·', text: '无动静' },
};

/** 构成条把 9 类合成 5 段，颜色全部取主题变量。 */
export const MIX_SEGMENTS: ReadonlyArray<{ id: string; label: string; keys: AttentionMixKey[]; color: string }> = [
  { id: 'decision', label: '决议', keys: ['decision'], color: 'var(--kb-indigo, #395B8A)' },
  { id: 'commitment', label: '承诺', keys: ['commitment'], color: 'var(--kb-accent, #C25E3B)' },
  { id: 'open', label: '假设 / 张力 / 反事实', keys: ['assumption', 'tension', 'counterfactual'], color: 'var(--kb-amber, #B87B22)' },
  { id: 'judgment', label: '判断', keys: ['judgment'], color: 'var(--kb-sage, #4F7A65)' },
  { id: 'material', label: '会议问题 / 文档 / 讨论', keys: ['meeting_question', 'document', 'discussion'], color: 'var(--kb-ink-4, #9ca3af)' },
];

export function mixSegments(mix: AttentionMix | undefined): Array<{ id: string; label: string; color: string; count: number }> {
  if (!mix) return [];
  return MIX_SEGMENTS.map((s) => ({
    id: s.id,
    label: s.label,
    color: s.color,
    count: s.keys.reduce((n, k) => n + (mix[k] ?? 0), 0),
  })).filter((s) => s.count > 0);
}

/** 热力分档：0 空，1 = 1–2，2 = 3–9，3 = 10–29，4 = 30+。 */
export function attentionTier(count: number): 0 | 1 | 2 | 3 | 4 {
  if (!(count > 0)) return 0;
  if (count >= 30) return 4;
  if (count >= 10) return 3;
  if (count >= 3) return 2;
  return 1;
}
export const ATTENTION_TIER_RANGES = ['1–2', '3–9', '10–29', '30+'] as const;
const TIER_PERCENT = [0, 10, 22, 38, 58] as const;

export function attentionHeat(count: number): string {
  const tier = attentionTier(count);
  return tier ? `color-mix(in srgb, var(--kb-accent, #C25E3B) ${TIER_PERCENT[tier]}%, transparent)` : 'transparent';
}

/** 周表头：月份变化时标出月份，其余只写日。 */
export function weekHeaders(weeks: AttentionWeek[]): Array<{ top: string; day: string; title: string }> {
  return weeks.map((w, i) => {
    const month = w.start.slice(5, 7);
    const prev = i > 0 ? weeks[i - 1].start.slice(5, 7) : null;
    return {
      top: month !== prev ? `${Number(month)}月` : '',
      day: String(Number(w.start.slice(8, 10))),
      title: `${w.start} – ${w.end}`,
    };
  });
}

export function lastActiveText(days: number | null): string {
  if (days === null) return '无日期';
  if (days === 0) return '今天';
  return `${days} 天前`;
}

/** 只有一条线的分组直接显示为一行，不再套一层分组头。 */
export function isSingleLineGroup(group: AttentionGroup): boolean {
  return group.lines.length === 1;
}

export function share(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}
