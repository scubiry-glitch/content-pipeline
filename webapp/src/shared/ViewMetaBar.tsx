// webapp/src/shared/ViewMetaBar.tsx
// 通用 ViewMeta 数据源指示条（ADR-006 P2.1 / P2.5 / PRD-014 M4.3）
// 统一展示：数据来源、引文命中率、降级状态、新鲜度、待复核计数（proposed + unowned）。

import { useState, type CSSProperties } from 'react';
import {
  DISPLAY_STATE_LABELS,
  VIEW_SOURCE_LABELS,
  formatFreshness,
  formatQuoteHitRate,
  type ViewMeta,
} from './viewMeta';

export interface ViewMetaBarProps {
  meta?: ViewMeta | null;
  /** 可选的数据表/视图来源说明（如 _axisDisplayTabs.ts 的 refs） */
  sourceRefs?: string[];
  sourceLabel?: string;
  /** 当前范围无主承诺数（unowned） */
  unownedCount?: number;
  /** 是否存在 L4 dirty 状态 */
  dirty?: boolean;
  /** 点击待复核芯片的回调 */
  onOpenReview?: () => void;
  /** 紧凑模式（用于三轴顶栏右侧） */
  compact?: boolean;
  /** 只在异常时出现：display_state=ok 且无待复核时整条隐藏 */
  quiet?: boolean;
  style?: CSSProperties;
}

const STATE_PALETTE: Record<'ok' | 'degraded' | 'empty', { bg: string; fg: string; bd: string }> = {
  ok:       { bg: 'rgba(16, 185, 129, 0.10)', fg: 'var(--kb-sage, #047857)', bd: 'rgba(16, 185, 129, 0.28)' },
  degraded: { bg: 'rgba(245, 158, 11, 0.14)', fg: 'var(--kb-amber, #b45309)', bd: 'rgba(245, 158, 11, 0.36)' },
  empty:    { bg: 'rgba(100, 116, 139, 0.10)', fg: 'var(--kb-ink-2, #475569)', bd: 'rgba(100, 116, 139, 0.24)' },
};

export function ViewMetaBar({
  meta,
  sourceRefs,
  sourceLabel,
  unownedCount = 0,
  dirty = false,
  onOpenReview,
  compact = false,
  quiet = false,
  style,
}: ViewMetaBarProps) {
  const displayState = meta?.display_state ?? 'empty';
  const palette = STATE_PALETTE[displayState];
  const quotePct = formatQuoteHitRate(meta?.quote_hit_rate);
  const proposedCount = Math.max(0, Number(meta?.proposed_relation_count ?? 0));
  const pendingTotal = proposedCount + Math.max(0, unownedCount);
  const lowQuote = (meta?.quote_hit_rate ?? 1) < 0.7;
  const [expanded, setExpanded] = useState(false);

  // 正常状态不占视觉权重：整条隐藏，只有降级/待复核/低引文命中才出现
  if (quiet && displayState === 'ok' && pendingTotal === 0 && !dirty && !lowQuote) return null;

  const abnormal =
    displayState === 'degraded' || pendingTotal > 0 || dirty || lowQuote;
  // 紧凑 + 安静模式下，异常先折叠成一颗琥珀色 chip，点击才展开细节
  if (quiet && compact && abnormal && !expanded) {
    const summary =
      displayState === 'degraded'
        ? '数据降级'
        : pendingTotal > 0
          ? `待复核 ${pendingTotal}`
          : dirty
            ? '待刷新'
            : '引文命中偏低';
    return (
      <button
        type="button"
        data-testid="view-meta-bar"
        data-display-state={displayState}
        onClick={() => setExpanded(true)}
        title="点击查看数据状态详情"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          padding: '2px 8px',
          borderRadius: 999,
          fontSize: 11,
          lineHeight: 1.3,
          whiteSpace: 'nowrap',
          cursor: 'pointer',
          border: '1px solid rgba(245, 158, 11, 0.42)',
          background: 'rgba(245, 158, 11, 0.12)',
          color: 'var(--kb-amber, #b45309)',
          fontWeight: 600,
          ...style,
        }}
      >
        <span style={{ width: 6, height: 6, borderRadius: 99, background: 'var(--kb-amber, #b45309)', display: 'inline-block' }} />
        {summary}
      </button>
    );
  }

  const chipStyle: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: compact ? '2px 7px' : '3px 9px',
    borderRadius: 999,
    fontFamily: 'var(--mono, ui-monospace, monospace)',
    fontSize: compact ? 10.5 : 11,
    lineHeight: 1.3,
    whiteSpace: 'nowrap',
    border: '1px solid var(--line, rgba(15, 23, 42, 0.12))',
    background: 'var(--paper-2, var(--kb-surface-2, #f8fafc))',
    color: 'var(--ink-2, var(--kb-ink-2, #334155))',
  };

  return (
    <div
      data-testid="view-meta-bar"
      data-display-state={displayState}
      style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: compact ? 5 : 8,
        ...style,
      }}
    >
      {/* 1. 数据源与运行模式（不直接展示接口路径等开发者信息） */}
      <span style={chipStyle} title="数据来源模式">
        <span style={{ opacity: 0.65 }}>源</span>
        <strong>{sourceLabel ?? (meta ? VIEW_SOURCE_LABELS[meta.source] : '未加载')}</strong>
      </span>

      {/* 2. 引文命中率 */}
      {quotePct && (
        <span
          style={{
            ...chipStyle,
            borderColor: (meta?.quote_hit_rate ?? 1) < 0.7 ? 'rgba(245, 158, 11, 0.4)' : undefined,
            color: (meta?.quote_hit_rate ?? 1) < 0.7 ? 'var(--kb-amber, #b45309)' : chipStyle.color,
          }}
          title="Stage 4 原话引文逐字命中率"
        >
          引文命中 <strong>{quotePct}</strong>
        </span>
      )}

      {/* 3. 降级 / 正常 / 空 状态徽章 */}
      <span
        style={{
          ...chipStyle,
          background: palette.bg,
          color: palette.fg,
          borderColor: palette.bd,
          fontWeight: 600,
        }}
        title={
          displayState === 'degraded'
            ? '当前数据含旧版来源、低引文命中率或局部降级兜底，请结合原话核验'
            : displayState === 'empty'
              ? '当前筛选范围内尚无记录'
              : 'L3 视图实时派生，状态正常'
        }
      >
        <span
          style={{
            width: 6,
            height: 6,
            borderRadius: 99,
            background: palette.fg,
            display: 'inline-block',
          }}
        />
        {DISPLAY_STATE_LABELS[displayState]}
      </span>

      {/* 4. 新鲜度 / dirty 标记 */}
      {dirty ? (
        <span
          style={{
            ...chipStyle,
            background: 'rgba(245, 158, 11, 0.12)',
            color: 'var(--kb-amber, #b45309)',
            borderColor: 'rgba(245, 158, 11, 0.35)',
          }}
          title="底层关系已更新，L4 摘要待重算"
        >
          待刷新
        </span>
      ) : (
        meta?.freshness && (
          <span style={{ ...chipStyle, background: 'transparent' }} title={`最新更新时间: ${meta.freshness}`}>
            更新 {formatFreshness(meta.freshness)}
          </span>
        )
      )}

      {/* 5. 待处理复核缺口（proposed + unowned） */}
      {pendingTotal > 0 && (
        <button
          type="button"
          onClick={onOpenReview}
          disabled={!onOpenReview}
          style={{
            ...chipStyle,
            background: 'rgba(217, 119, 6, 0.12)',
            color: 'var(--kb-amber, #92400e)',
            borderColor: 'rgba(217, 119, 6, 0.42)',
            cursor: onOpenReview ? 'pointer' : 'default',
            fontWeight: 600,
          }}
          title={`待确认关系 ${proposedCount} 条 · 待绑定人物 ${unownedCount} 条`}
        >
          待复核 {pendingTotal}
          {!compact && (
            <span style={{ fontWeight: 400, opacity: 0.85 }}>
              ({proposedCount > 0 ? `${proposedCount} 关系` : ''}
              {proposedCount > 0 && unownedCount > 0 ? ' / ' : ''}
              {unownedCount > 0 ? `${unownedCount} 无主` : ''})
            </span>
          )}
        </button>
      )}

      {quiet && compact && abnormal && expanded && (
        <button
          type="button"
          onClick={() => setExpanded(false)}
          title="收起数据状态详情"
          style={{ ...chipStyle, cursor: 'pointer', background: 'transparent' }}
        >
          收起
        </button>
      )}
    </div>
  );
}
