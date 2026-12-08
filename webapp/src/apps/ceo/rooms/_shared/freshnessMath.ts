// CEO 房间 · 数据状态工具（纯函数，无 React 依赖）
// 目的：房间不再悄悄回退到示例数据；改为如实显示"无数据 / 数据截至 X"。

const DAY_MS = 86_400_000;
export const STALE_AFTER_DAYS = 14;

/** 后端返回 0–1 比例；统一转成 0–100 的整数百分比。已是百分比（>1）的原样取整。 */
export function fractionToPercent(v: number | null | undefined): number {
  if (v == null || !Number.isFinite(v)) return 0;
  return Math.round(v > 1 ? v : v * 100);
}

function sydneyDay(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Sydney',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

/** 纯日期（YYYY-MM-DD）原样取；带时间的时间戳换算成悉尼日历日（否则悉尼上午写入的会被算成"昨天"）。 */
function toDay(v: string | Date | null | undefined): string | null {
  if (v == null) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : sydneyDay(v);
  const s = String(v);
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (!m || Number.isNaN(Date.parse(m[1]))) return null;
  if (s.length > 10) {
    const t = Date.parse(s);
    if (!Number.isNaN(t)) return sydneyDay(new Date(t));
  }
  return m[1];
}

export interface Staleness {
  asOf: string;
  days: number;
  stale: boolean;
}

/** 数据最新日期距今（悉尼日历日）多少天，超过阈值视为过期。 */
export function staleness(
  asOf: string | Date | null | undefined,
  now: Date = new Date(),
  thresholdDays = STALE_AFTER_DAYS,
): Staleness | null {
  const day = toDay(asOf);
  if (!day) return null;
  const days = Math.max(0, Math.round((Date.parse(sydneyDay(now)) - Date.parse(day)) / DAY_MS));
  return { asOf: day, days, stale: days > thresholdDays };
}

/** 多个候选日期里取最新的一天（YYYY-MM-DD）。 */
export function latestDate(values: Array<string | Date | null | undefined>): string | null {
  let best: string | null = null;
  for (const v of values) {
    const d = toDay(v);
    if (d && (!best || d > best)) best = d;
  }
  return best;
}

/** 房间 ViewMeta（后端 /api/v1/ceo/rooms/freshness 的 rooms[room].meta） */
export interface RoomViewMetaLike {
  freshness: string | null;
  display_state: 'ok' | 'degraded' | 'empty';
}

export interface RoomBadgeInput {
  asOf: string | null;
  stale: boolean;
  staleSources: Array<{ label: string }>;
  /** 新后端必带；旧后端没有时按 asOf / stale 推断 */
  meta?: RoomViewMetaLike;
}

/** 页头徽标：empty → 暂无数据；否则"数据截至 X · N 天前"，degraded 或个别来源过期时告警。 */
export function roomBadge(f: RoomBadgeInput, now: Date = new Date()): { text: string; warn: boolean } {
  const state = f.meta?.display_state ?? (f.asOf ? (f.stale ? 'degraded' : 'ok') : 'empty');
  const st = state === 'empty' ? null : staleness(f.meta?.freshness ?? f.asOf, now);
  if (!st) return { text: '暂无数据', warn: true };
  const partial = state === 'ok' && f.staleSources.length > 0;
  return {
    text: `数据截至 ${st.asOf}${st.days > 0 ? ` · ${st.days} 天前` : ' · 今天'}` + (partial ? ` · ${f.staleSources.length} 项过期` : ''),
    warn: state !== 'ok' || partial,
  };
}
