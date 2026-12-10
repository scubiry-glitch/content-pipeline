// webapp/src/apps/knowledge/TimelineCanvasView.tsx
// 纯渲染层：泳道 × 真实时间 × SVG 因果箭头 + 时间链列表 + 无日期诚实分区
import React from 'react';
import { formatPivotCellLabel, type KnowledgeSourceKind } from './pivotModel';
import type { TimeChain, TimelineEvent, TimelineLayout } from './timelineModel';

export interface TimelineCanvasViewProps {
  layout: TimelineLayout;
  chains: TimeChain[];
  undated: TimelineEvent[];
  mode: 'axis' | 'chains';
  onOpenLane?: (lineKey: string) => void;
  onOpenNode?: (kind: KnowledgeSourceKind, id: string) => void;
}

const KIND_COLOR: Record<KnowledgeSourceKind, string> = {
  document: 'var(--kb-series-2, #2563eb)',
  meeting_question: 'var(--kb-series-1, #059669)',
  discussion: 'var(--kb-series-3, #d97706)',
  meeting_signal: 'var(--kb-rose, #9f1239)',
};

/** 画布最小宽度：手机上不再把事件标签和刻度挤成一团，改为框内横向滑动 */
const TIMELINE_MIN_WIDTH = 760;
const LANE_COLUMNS = 'clamp(128px, 30vw, 220px) 1fr';
const STICKY_LABEL = { position: 'sticky', left: 0, zIndex: 2 } as const;

const KIND_SOFT_BG: Record<KnowledgeSourceKind, string> = {
  document: 'var(--kb-accent-soft, #eff6ff)',
  meeting_question: 'var(--kb-sage-soft, #ecfdf5)',
  discussion: 'var(--kb-amber-soft, #fef3c7)',
  meeting_signal: 'var(--kb-rose-soft, #fff1f2)',
};

function daysBetween(a: string | null, b: string | null): number | null {
  if (!a || !b) return null;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return null;
  return Math.max(0, Math.round((tb - ta) / 86_400_000));
}

export function TimelineCanvasView({
  layout,
  chains,
  undated,
  mode,
  onOpenLane,
  onOpenNode,
}: TimelineCanvasViewProps) {
  if (mode === 'chains') {
    const totalNodes = chains.reduce((acc, c) => acc + c.steps.length, 0);
    const totalEdges = chains.reduce((acc, c) => acc + c.edgeCount, 0);
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {chains.length > 0 && (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
              padding: '10px 14px',
              borderRadius: 10,
              border: '1px solid var(--kb-line, #e5e7eb)',
              background: 'var(--kb-surface-2, #f9fafb)',
              fontSize: 12,
              color: 'var(--kb-ink-2, #4b5563)',
            }}
          >
            <div>
              共 <strong>{chains.length}</strong> 条因果时间链 · <strong>{totalNodes}</strong> 个关键节点 ·{' '}
              <strong>{totalEdges}</strong> 条因果边
            </div>
            <div aria-label="来源图例" style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              {(Object.keys(KIND_COLOR) as KnowledgeSourceKind[]).map((kind) => (
                <span key={kind} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: KIND_COLOR[kind], display: 'inline-block' }} />
                  {formatPivotCellLabel('nodeType', kind)}
                </span>
              ))}
            </div>
          </div>
        )}

        {chains.length === 0 ? (
          <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, border: '1px dashed var(--kb-line, #d1d5db)', borderRadius: 10, padding: 24, textAlign: 'center', background: 'var(--kb-surface, #fff)' }}>
            当前工作区暂无成链的因果时间记录（至少需要同一泳道内 2 个有日期的关联事件）。
          </div>
        ) : (
          chains.map((chain) => {
            const firstAt = chain.steps[0]?.at?.slice(0, 10) ?? null;
            const lastAt = chain.steps[chain.steps.length - 1]?.at?.slice(0, 10) ?? null;
            const spanDays = daysBetween(chain.steps[0]?.at ?? null, chain.steps[chain.steps.length - 1]?.at ?? null);
            return (
              <section
                key={chain.lineKey}
                style={{
                  border: '1px solid var(--kb-line, #e5e7eb)',
                  borderRadius: 12,
                  overflow: 'hidden',
                  background: 'var(--kb-surface, #fff)',
                }}
              >
                <header
                  style={{
                    padding: '12px 16px',
                    background: 'var(--kb-surface-2, #f9fafb)',
                    borderBottom: '1px solid var(--kb-line, #e5e7eb)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    {onOpenLane ? (
                      <button
                        type="button"
                        onClick={() => onOpenLane(chain.lineKey)}
                        style={{
                          background: 'none',
                          border: 'none',
                          padding: 0,
                          fontSize: 15,
                          fontWeight: 700,
                          color: 'var(--kb-ink, #111827)',
                          cursor: 'pointer',
                          textAlign: 'left',
                        }}
                      >
                        {chain.lineLabel} <span style={{ color: 'var(--kb-accent, #1d4ed8)', fontWeight: 500 }}>→</span>
                      </button>
                    ) : (
                      <strong style={{ fontSize: 15, color: 'var(--kb-ink, #111827)' }}>{chain.lineLabel}</strong>
                    )}
                    {firstAt && lastAt && (
                      <span
                        style={{
                          fontSize: 11,
                          fontVariantNumeric: 'tabular-nums',
                          padding: '2px 8px',
                          borderRadius: 999,
                          background: 'var(--kb-surface, #fff)',
                          border: '1px solid var(--kb-line, #e5e7eb)',
                          color: 'var(--kb-ink-3, #6b7280)',
                        }}
                      >
                        {firstAt === lastAt ? firstAt : `${firstAt} → ${lastAt}`}
                        {spanDays !== null && spanDays > 0 ? ` · 跨度 ${spanDays} 天` : ''}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 11 }}>
                    <span
                      style={{
                        padding: '2px 8px',
                        borderRadius: 999,
                        background: 'var(--kb-accent-soft, #eff6ff)',
                        color: 'var(--kb-accent, #1d4ed8)',
                        fontWeight: 600,
                      }}
                    >
                      {chain.steps.length} 节点
                    </span>
                    <span
                      style={{
                        padding: '2px 8px',
                        borderRadius: 999,
                        background: 'var(--kb-surface, #fff)',
                        border: '1px solid var(--kb-line, #e5e7eb)',
                        color: 'var(--kb-ink-2, #4b5563)',
                      }}
                    >
                      {chain.edgeCount} 因果边
                    </span>
                  </div>
                </header>

                <ol style={{ listStyle: 'none', margin: 0, padding: '16px 16px 14px', display: 'flex', flexDirection: 'column' }}>
                  {chain.steps.map((step, idx) => {
                    const isLast = idx === chain.steps.length - 1;
                    const nextStep = !isLast ? chain.steps[idx + 1] : null;
                    const gap = nextStep ? daysBetween(step.at, nextStep.at) : null;
                    const dotColor = KIND_COLOR[step.kind];
                    return (
                      <li
                        key={step.key}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'minmax(74px, 92px) 24px 1fr',
                          gap: '0 10px',
                          alignItems: 'stretch',
                        }}
                      >
                        <div style={{ paddingTop: 10, textAlign: 'right' }}>
                          <time
                            style={{
                              display: 'block',
                              fontSize: 12,
                              fontWeight: 600,
                              fontVariantNumeric: 'tabular-nums',
                              color: 'var(--kb-ink-2, #4b5563)',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {step.at ? step.at.slice(0, 10) : '无日期'}
                          </time>
                          <span style={{ fontSize: 10.5, color: 'var(--kb-ink-3, #6b7280)' }}>
                            #{String(idx + 1).padStart(2, '0')}
                          </span>
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                          <span
                            style={{
                              width: 12,
                              height: 12,
                              borderRadius: '50%',
                              background: dotColor,
                              border: '2px solid var(--kb-surface, #fff)',
                              boxShadow: '0 0 0 2px var(--kb-line, #e5e7eb)',
                              marginTop: 12,
                              flexShrink: 0,
                            }}
                          />
                          {!isLast && (
                            <span
                              aria-hidden="true"
                              style={{
                                width: 2,
                                flex: 1,
                                minHeight: 26,
                                background: 'var(--kb-line, #e5e7eb)',
                                marginTop: 4,
                              }}
                            />
                          )}
                        </div>

                        <div style={{ paddingBottom: isLast ? 0 : 12, minWidth: 0 }}>
                          <button
                            type="button"
                            onClick={() => onOpenNode?.(step.kind, step.id)}
                            style={{
                              width: '100%',
                              padding: '10px 12px',
                              borderRadius: 8,
                              border: '1px solid var(--kb-line-soft, #f3f4f6)',
                              borderLeft: `3px solid ${dotColor}`,
                              background: 'var(--kb-surface-2, #f9fafb)',
                              cursor: onOpenNode ? 'pointer' : 'default',
                              textAlign: 'left',
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 10,
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, flexWrap: 'wrap' }}>
                                <span
                                  style={{
                                    fontSize: 11,
                                    padding: '1px 7px',
                                    borderRadius: 999,
                                    background: KIND_SOFT_BG[step.kind],
                                    color: dotColor,
                                    fontWeight: 600,
                                  }}
                                >
                                  {formatPivotCellLabel('nodeType', step.kind)}
                                </span>
                              </div>
                              <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--kb-ink, #111827)', lineHeight: 1.45, overflowWrap: 'anywhere' }}>
                                {step.title}
                              </div>
                            </div>
                            {onOpenNode && (
                              <span aria-hidden="true" style={{ fontSize: 13, color: 'var(--kb-ink-3, #6b7280)', flexShrink: 0 }}>
                                ↗
                              </span>
                            )}
                          </button>

                          {!isLast && (
                            <div style={{ marginTop: 6, paddingLeft: 4, fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>
                              <span
                                style={{
                                  display: 'inline-block',
                                  padding: '1px 8px',
                                  borderRadius: 999,
                                  background: 'var(--kb-surface, #fff)',
                                  border: '1px solid var(--kb-line-soft, #f3f4f6)',
                                }}
                              >
                                ↓ {gap !== null ? (gap === 0 ? '同日推进' : `间隔 ${gap} 天`) : '后续关联'}
                              </span>
                            </div>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </section>
            );
          })
        )}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {layout.lanes.length > 0 && (
        <div aria-label="来源图例" style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>
          {(Object.keys(KIND_COLOR) as KnowledgeSourceKind[]).map((kind) => (
            <span key={kind} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span style={{ width: 10, height: 10, borderRadius: '50%', background: KIND_COLOR[kind], display: 'inline-block' }} />
              {formatPivotCellLabel('nodeType', kind)}
            </span>
          ))}
        </div>
      )}
      {layout.lanes.length === 0 ? (
        <div role="status" style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, border: '1px dashed var(--kb-line, #d1d5db)', borderRadius: 8, padding: 20, textAlign: 'center' }}>
          当前筛选条件下没有带日期的时间轴事件。
        </div>
      ) : (
        <div style={{ border: '1px solid var(--kb-line, #e5e7eb)', borderRadius: 10, overflow: 'hidden', background: 'var(--kb-surface, #fff)' }}>
          {/* 窄屏：画布保持最小宽度、在框内横向滑动，左侧泳道名固定不动 */}
          <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
          <div style={{ minWidth: TIMELINE_MIN_WIDTH }}>
          {/* 顶部真实时间刻度尺 */}
          <div style={{ display: 'grid', gridTemplateColumns: LANE_COLUMNS, borderBottom: '1px solid var(--kb-line, #e5e7eb)', background: 'var(--kb-surface-2, #f9fafb)', fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>
            <div style={{ ...STICKY_LABEL, background: 'var(--kb-surface-2, #f9fafb)', padding: '8px 12px', fontWeight: 600, borderRight: '1px solid var(--kb-line, #e5e7eb)' }}>故事线泳道</div>
            <div style={{ position: 'relative', height: 30, margin: '0 64px' }}>
              {layout.ticks.map((t) => (
                <span
                  key={t.ms}
                  style={{
                    position: 'absolute',
                    left: `${t.xPct}%`,
                    top: 8,
                    transform: 'translateX(-50%)',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {t.label}
                </span>
              ))}
            </div>
          </div>

          {/* 泳道行 */}
          {layout.lanes.map((lane) => (
            <div
              key={lane.key}
              style={{ display: 'grid', gridTemplateColumns: LANE_COLUMNS, borderBottom: '1px solid var(--kb-line-soft, #f3f4f6)', alignItems: 'stretch' }}
            >
              <div style={{ ...STICKY_LABEL, background: 'var(--kb-surface, #fff)', padding: '12px', borderRight: '1px solid var(--kb-line, #e5e7eb)', fontSize: 13, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                {onOpenLane ? (
                  <button
                    type="button"
                    onClick={() => onOpenLane(lane.key)}
                    style={{ background: 'none', border: 'none', padding: 0, color: 'var(--kb-accent, #1d4ed8)', fontWeight: 600, cursor: 'pointer', textAlign: 'left' }}
                  >
                    {lane.label}
                  </button>
                ) : (
                  <strong>{lane.label}</strong>
                )}
                <div style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)', marginTop: 2 }}>
                  {lane.nodes.length} 事件 · {lane.arrows.length} 因果边
                </div>
              </div>

              <div style={{ position: 'relative', height: 74, margin: '0 64px' }}>
                {/* SVG 轨道与因果箭头 */}
                <svg
                  viewBox="0 0 1000 74"
                  preserveAspectRatio="none"
                  style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
                >
                  <defs>
                    <marker id="tl-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                      <path d="M 0 0 L 8 4 L 0 8 z" style={{ fill: 'var(--kb-ink-3, #64748b)' }} />
                    </marker>
                  </defs>
                  <line x1="0" y1="36" x2="1000" y2="36" style={{ stroke: 'var(--kb-line, #e5e7eb)' }} strokeWidth="2" />
                  {lane.arrows.map((a, idx) => {
                    const x1 = Math.round(a.fromX * 10);
                    const x2 = Math.round(a.toX * 10);
                    const mid = Math.round((x1 + x2) / 2);
                    return (
                      <path
                        key={`${a.fromKey}-${a.toKey}-${idx}`}
                        d={`M ${x1} 30 Q ${mid} 10 ${x2} 30`}
                        fill="none"
                        style={{ stroke: 'var(--kb-ink-3, #64748b)' }}
                        strokeWidth="1.5"
                        markerEnd="url(#tl-arrow)"
                      />
                    );
                  })}
                </svg>

                {/* 事件圆点与标签 */}
                {lane.nodes.map((node) => (
                  <button
                    key={node.key}
                    type="button"
                    title={`${node.at?.slice(0, 10) ?? ''} · ${node.title}`}
                    onClick={() => onOpenNode?.(node.kind, node.id)}
                    style={{
                      position: 'absolute',
                      left: `${node.xPct}%`,
                      top: 28,
                      transform: 'translateX(-50%)',
                      background: 'none',
                      border: 'none',
                      padding: 0,
                      cursor: onOpenNode ? 'pointer' : 'default',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      maxWidth: 130,
                    }}
                  >
                    <span
                      style={{
                        width: 14,
                        height: 14,
                        borderRadius: '50%',
                        background: KIND_COLOR[node.kind],
                        border: '2px solid var(--kb-surface, #fff)',
                        boxShadow: '0 0 0 1px var(--kb-line, #cbd5e1)',
                        display: 'inline-block',
                      }}
                    />
                    <span
                      style={{
                        marginTop: 4,
                        fontSize: 11,
                        color: 'var(--kb-ink, #1f2937)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        maxWidth: 120,
                      }}
                    >
                      {node.title}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ))}
          </div>
          </div>
        </div>
      )}

      {/* 无日期事件诚实分区 */}
      {undated.length > 0 && (
        <section style={{ border: '1px dashed var(--kb-line, #d1d5db)', borderRadius: 8, padding: 12, background: 'var(--kb-surface-2, #fafafa)' }}>
          <strong style={{ fontSize: 13, color: 'var(--kb-ink-2, #4b5563)' }}>无日期节点（{undated.length} 条，未强行落到时间轴）</strong>
          <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 12, color: 'var(--kb-ink-2, #4b5563)' }}>
            {undated.slice(0, 20).map((u) => (
              <li key={u.key} style={{ margin: '3px 0' }}>
                [{formatPivotCellLabel('nodeType', u.kind)}] {u.title}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
