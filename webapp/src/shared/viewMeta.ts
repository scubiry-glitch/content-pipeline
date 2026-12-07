// webapp/src/shared/viewMeta.ts
// ViewMeta 降级契约前端类型与格式化工具（ADR-006 P1.4 / P2.1 / PRD-014）

export type ViewSource = 'staged' | 'legacy' | 'mixed' | 'unknown';
export type ViewDisplayState = 'ok' | 'degraded' | 'empty';

export interface ViewMeta {
  source: ViewSource;
  freshness: string | null;
  display_state: ViewDisplayState;
  quote_hit_rate?: number | null;
  proposed_relation_count?: number;
}

export const VIEW_SOURCE_LABELS: Record<ViewSource, string> = {
  staged: 'Staged 分层',
  legacy: 'Legacy 旧版',
  mixed: '混合来源',
  unknown: '来源未知',
};

export const DISPLAY_STATE_LABELS: Record<ViewDisplayState, string> = {
  ok: '正常',
  degraded: '降级',
  empty: '暂无数据',
};

export function formatFreshness(iso: string | null | undefined): string {
  if (!iso) return '未记录';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '未记录';
  const diffMin = Math.floor((Date.now() - ms) / 60_000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay} 天前`;
  return new Date(ms).toISOString().slice(0, 10);
}

export function formatQuoteHitRate(rate: number | null | undefined): string | null {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return null;
  return `${Math.round(Math.max(0, Math.min(1, rate)) * 100)}%`;
}
