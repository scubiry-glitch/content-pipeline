// A3.8 战略注意力矩阵：方向（知识轴 / 议题分组）→ 故事线 × 最近 N 周。
// 只读投影，不落库；数字是「带日期的来源节点数」（同一节点在一个格子里只算一次）。
// 判定规则写死在这里并由单测锁定，页面只展示，不另算。
import { sourceKey } from '../storylines/aggregation.js';
import type { KnowledgeNode, KnowledgeProjection } from './projection.js';

const DAY = 86_400_000;
export const ATTENTION_DEFAULT_WEEKS = 12;
export const ATTENTION_EVIDENCE_LIMIT = 50;
/** 冷却：累计至少这么多条证据，近 30 天却为 0。 */
export const COOLING_MIN_TOTAL = 20;
/** 休眠：最后一条证据早于这么多天。 */
export const DORMANT_DAYS = 90;
/** 热点：近 30 天至少这么多条，且排进前 HOT_TOP。 */
export const HOT_MIN_LAST30 = 10;
export const HOT_TOP = 3;

export type AttentionTrend = 'rising' | 'falling' | 'flat' | 'idle';
export type AttentionFlag = 'hot' | 'cooling' | 'dormant' | 'date_anomaly';
/** 格子构成：会议信号按子类型，其余按来源类型。 */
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

export interface AttentionWeek {
  start: string;
  end: string;
}

interface Stats {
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

/** 本周一 00:00 UTC。 */
function weekStart(now: Date): number {
  const d = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return d - ((new Date(d).getUTCDay() + 6) % 7) * DAY;
}

export function attentionWeeks(now: Date, weeks: number): AttentionWeek[] {
  const current = weekStart(now);
  return Array.from({ length: weeks }, (_, i) => {
    const start = current - (weeks - 1 - i) * 7 * DAY;
    return {
      start: new Date(start).toISOString().slice(0, 10),
      end: new Date(start + 6 * DAY).toISOString().slice(0, 10),
    };
  });
}

/** 近 30 天对比前 30 天：翻 1.5 倍且至少 3 条为升温，跌到一半以下且原先至少 3 条为降温。 */
export function attentionTrend(last30: number, prev30: number): AttentionTrend {
  if (!last30 && !prev30) return 'idle';
  if (last30 >= 3 && last30 >= prev30 * 1.5) return 'rising';
  if (prev30 >= 3 && last30 <= prev30 * 0.5) return 'falling';
  return 'flat';
}

function mixKey(n: KnowledgeNode): AttentionMixKey {
  return (n.kind === 'meeting_signal' && n.signalType ? n.signalType : n.kind) as AttentionMixKey;
}

function stats(nodes: Iterable<KnowledgeNode>, now: Date, weeks: AttentionWeek[]) {
  const nowMs = now.getTime();
  const first = Date.parse(weeks[0].start + 'T00:00:00Z');
  const weekly = weeks.map(() => 0);
  const mix = weeks.map(() => ({}) as Partial<Record<AttentionMixKey, number>>);
  const recentMix: Partial<Record<AttentionMixKey, number>> = {};
  let total = 0,
    last30 = 0,
    prev30 = 0,
    last90 = 0,
    future = 0,
    undated = 0,
    last = -Infinity;
  for (const n of nodes) {
    total++;
    const t = n.at ? Date.parse(n.at) : NaN;
    if (!Number.isFinite(t)) {
      undated++;
      continue;
    }
    // 晚于明天的日期视为异常，不进周格子、不算最后活跃。
    if (t > nowMs + DAY) {
      future++;
      continue;
    }
    const age = (nowMs - t) / DAY;
    if (age < 30) last30++;
    else if (age < 60) prev30++;
    if (age < 90) {
      last90++;
      const k = mixKey(n);
      recentMix[k] = (recentMix[k] ?? 0) + 1;
    }
    if (t > last) last = t;
    const w = Math.floor((t - first) / (7 * DAY));
    if (w >= 0 && w < weeks.length) {
      weekly[w]++;
      const k = mixKey(n);
      mix[w][k] = (mix[w][k] ?? 0) + 1;
    }
  }
  const s: Stats = {
    weekly,
    total,
    last30,
    prev30,
    last90,
    lastAt: Number.isFinite(last) ? new Date(last).toISOString() : null,
    daysSinceLast: Number.isFinite(last) ? Math.max(0, Math.floor((nowMs - last) / DAY)) : null,
    trend: attentionTrend(last30, prev30),
    future,
    undated,
  };
  return { ...s, mix, recentMix };
}

export function knowledgeAttention(
  p: KnowledgeProjection,
  opts: { now?: Date; weeks?: number } = {},
) {
  const now = opts.now ?? new Date();
  const weeks = attentionWeeks(now, Math.min(52, Math.max(4, Math.floor(opts.weeks ?? ATTENTION_DEFAULT_WEEKS))));
  const groupOf = new Map<string, KnowledgeProjection['groups'][number]>();
  for (const g of p.groups) for (const key of g.lines) if (!groupOf.has(key)) groupOf.set(key, g);
  const evidence = new Map<string, KnowledgeNode>();
  const lines = p.lines.map((l) => {
    const nodes = new Map<string, KnowledgeNode>();
    for (const m of l.members) {
      const key = sourceKey(m);
      const node = p.nodeByKey.get(key);
      if (!node) continue;
      nodes.set(key, node);
      evidence.set(key, node);
    }
    const g = groupOf.get(l.key);
    return {
      key: l.key,
      label: l.label,
      groupId: g?.id ?? null,
      status: l.status,
      dimension: p.routeDimensions.get(l.key) ?? null,
      goal: p.routeGoals.get(l.key) ?? null,
      okr: l.okrMatches.length > 0,
      contentReady: l.content.qualified,
      nodeKeys: nodes,
      ...stats(nodes.values(), now, weeks),
      flags: [] as AttentionFlag[],
    };
  });
  // 热点：近 30 天量排前几且过门槛；冷却 / 休眠看历史量与最后活跃。
  const hot = new Set(
    lines
      .filter((l) => l.last30 >= HOT_MIN_LAST30)
      .sort((a, b) => b.last30 - a.last30 || a.label.localeCompare(b.label, 'zh'))
      .slice(0, HOT_TOP)
      .map((l) => l.key),
  );
  for (const l of lines) {
    if (hot.has(l.key)) l.flags.push('hot');
    if (l.daysSinceLast !== null && l.daysSinceLast > DORMANT_DAYS) l.flags.push('dormant');
    else if (l.last30 === 0 && l.total >= COOLING_MIN_TOTAL) l.flags.push('cooling');
    if (l.future > 0) l.flags.push('date_anomaly');
  }
  const byGroup = new Map<string, typeof lines>();
  for (const l of lines) {
    const id = l.groupId ?? '';
    byGroup.set(id, [...(byGroup.get(id) ?? []), l]);
  }
  const groupMeta = new Map(p.groups.map((g) => [g.id, g]));
  const groups = [...byGroup.entries()]
    .map(([id, ls]) => {
      const nodes = new Map<string, KnowledgeNode>();
      for (const l of ls) for (const [k, n] of l.nodeKeys) nodes.set(k, n);
      const { mix: _mix, recentMix: _recent, ...s } = stats(nodes.values(), now, weeks);
      const g = groupMeta.get(id);
      return {
        id: id || null,
        name: g?.name ?? '未分组',
        axis: g?.axis ?? null,
        ...s,
        flagged: ls.filter((l) => l.flags.some((f) => f !== 'hot')).length,
        lines: ls
          .sort((a, b) => b.last90 - a.last90 || b.total - a.total || a.label.localeCompare(b.label, 'zh'))
          .map(({ nodeKeys: _n, ...l }) => l),
      };
    })
    .sort((a, b) => b.last90 - a.last90 || b.total - a.total || a.name.localeCompare(b.name, 'zh'));
  const unroutedNodes = p.nodes.filter((n) => !n.lineKeys.length);
  const { mix: _m, recentMix: unroutedMix, ...unrouted } = stats(unroutedNodes, now, weeks);
  const flagged = (f: AttentionFlag) =>
    lines.filter((l) => l.flags.includes(f)).map((l) => ({ key: l.key, label: l.label }));
  return {
    data: {
      now: now.toISOString(),
      weeks,
      groups,
      unrouted: { ...unrouted, recentMix: unroutedMix },
      summary: {
        lines: lines.length,
        hot: flagged('hot'),
        cooling: flagged('cooling'),
        dormant: flagged('dormant'),
        dateAnomaly: flagged('date_anomaly'),
        last30: { routed: stats(evidence.values(), now, weeks).last30, unrouted: unrouted.last30 },
      },
      rules: {
        coolingMinTotal: COOLING_MIN_TOTAL,
        dormantDays: DORMANT_DAYS,
        hotMinLast30: HOT_MIN_LAST30,
        hotTop: HOT_TOP,
      },
    },
    meta: p.meta(evidence.values()),
  };
}

/** 下钻：某条线 / 某个分组 / 未挂线材料在 [from, to] 日期内的证据，按时间倒序。 */
export function knowledgeAttentionEvidence(
  p: KnowledgeProjection,
  q: { line?: string; group?: string; unrouted?: boolean; from?: string; to?: string },
) {
  let nodes: KnowledgeNode[];
  if (q.unrouted) nodes = p.nodes.filter((n) => !n.lineKeys.length);
  else {
    const keys = q.line
      ? new Set([q.line])
      : new Set(p.groups.find((g) => g.id === q.group)?.lines ?? []);
    const seen = new Map<string, KnowledgeNode>();
    for (const l of p.lines)
      if (keys.has(l.key))
        for (const m of l.members) {
          const node = p.nodeByKey.get(sourceKey(m));
          if (node) seen.set(sourceKey(m), node);
        }
    nodes = [...seen.values()];
  }
  const from = q.from ? Date.parse(q.from + 'T00:00:00Z') : -Infinity;
  const to = q.to ? Date.parse(q.to + 'T00:00:00Z') + DAY : Infinity;
  const hit = nodes
    .filter((n) => {
      if (!q.from && !q.to) return true;
      const t = n.at ? Date.parse(n.at) : NaN;
      return Number.isFinite(t) && t >= from && t < to;
    })
    .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '') || a.id.localeCompare(b.id));
  return {
    data: {
      total: hit.length,
      items: hit.slice(0, ATTENTION_EVIDENCE_LIMIT).map((n) => ({
        id: n.id,
        kind: n.kind,
        title: (n.title ?? '').slice(0, 160),
        at: n.at,
        signalType: n.signalType,
      })),
    },
    meta: p.meta(hit),
  };
}
