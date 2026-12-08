// api/src/kernel/contracts/viewMeta.ts
// ViewMeta 降级契约（ADR-006 P1.4 / PRD-014）
// 所有 L3 视图读接口统一附带 meta，供前端数据源指示条与降级提示消费。

export type ViewSource = 'staged' | 'legacy' | 'mixed' | 'unknown';
export type ViewDisplayState = 'ok' | 'degraded' | 'empty';

export interface ViewMeta {
  source: ViewSource;
  /** 最新一条底层记录的 ISO 时间戳；空视图为 null */
  freshness: string | null;
  display_state: ViewDisplayState;
  quote_hit_rate?: number | null;
  proposed_relation_count?: number;
}

export interface ViewMetaRowLike {
  source?: string | null;
  updated_at?: string | Date | null;
  created_at?: string | Date | null;
  display_state?: string | null;
  proposed_relation_count?: number | string | null;
}

export interface BuildViewMetaOptions {
  /** 显式覆盖引文命中率（0..1） */
  quoteHitRate?: number | null;
  /** 显式覆盖待确认关系数（默认累加各行 proposed_relation_count） */
  proposedRelationCount?: number;
  /** 引文命中率低于该阈值时降级为 degraded（默认 0.7） */
  degradedQuoteThreshold?: number;
  /** 强制标记为 degraded（如局部查询失败降级兜底） */
  forceDegraded?: boolean;
}

function toIso(v: string | Date | null | undefined): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

/**
 * 从一组 L3 视图行构造标准化 ViewMeta。
 */
export function buildViewMeta(
  rows: ReadonlyArray<ViewMetaRowLike>,
  opts: BuildViewMetaOptions = {},
): ViewMeta {
  const threshold = opts.degradedQuoteThreshold ?? 0.7;

  if (!rows || rows.length === 0) {
    return {
      source: 'unknown',
      freshness: null,
      display_state: opts.forceDegraded ? 'degraded' : 'empty',
      ...(opts.quoteHitRate !== undefined ? { quote_hit_rate: opts.quoteHitRate } : {}),
      proposed_relation_count: opts.proposedRelationCount ?? 0,
    };
  }

  let stagedCount = 0;
  let legacyCount = 0;
  let hasDegradedRow = false;
  let freshestMs = -Infinity;
  let freshestIso: string | null = null;
  let proposedSum = 0;

  for (const r of rows) {
    const src = String(r.source ?? '').trim().toLowerCase();
    if (src === 'staged') stagedCount += 1;
    else if (src) legacyCount += 1;

    if (r.display_state === 'degraded') hasDegradedRow = true;

    const pCount = Number(r.proposed_relation_count ?? 0);
    if (Number.isFinite(pCount) && pCount > 0) proposedSum += pCount;

    const ts = toIso(r.updated_at ?? r.created_at);
    if (ts) {
      const ms = Date.parse(ts);
      if (ms > freshestMs) {
        freshestMs = ms;
        freshestIso = ts;
      }
    }
  }

  let source: ViewSource = 'unknown';
  if (stagedCount > 0 && legacyCount === 0) source = 'staged';
  else if (stagedCount === 0 && legacyCount > 0) source = 'legacy';
  else if (stagedCount > 0 && legacyCount > 0) source = 'mixed';

  const lowQuote =
    typeof opts.quoteHitRate === 'number' &&
    Number.isFinite(opts.quoteHitRate) &&
    opts.quoteHitRate < threshold;

  const display_state: ViewDisplayState =
    opts.forceDegraded || hasDegradedRow || source === 'legacy' || lowQuote
      ? 'degraded'
      : 'ok';

  return {
    source,
    freshness: freshestIso,
    display_state,
    ...(opts.quoteHitRate !== undefined ? { quote_hit_rate: opts.quoteHitRate } : {}),
    proposed_relation_count:
      opts.proposedRelationCount !== undefined ? opts.proposedRelationCount : proposedSum,
  };
}
