// webapp/src/apps/meeting/topics/TopicBriefsView.tsx
// 议题优先横向视图容器（ADR-006 P2.3 / P2.5）
// 同时服务：单场会议 View A「议题脉络」Tab & Scope 页「议题」Tab；纯读 /api/v1，对空数据与降级状态完整防御。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ViewMetaBar } from '../../../shared/ViewMetaBar';
import { useIsMobile } from '../../../shared/useIsMobile';
import { relationReviewLink } from '../../../shared/appLinks';
import { meetingV1Api, type TopicBriefsResponse } from '../v1Api';
import { TopicBriefCard, type TranscriptTurnLike } from './TopicBriefCard';
import { InlineReviewModal, type InlineReviewTarget } from '../review/InlineReviewModal';

export interface TopicBriefsViewProps {
  targetKind: 'meeting' | 'scope';
  targetId: string | null | undefined;
  transcriptTurns?: TranscriptTurnLike[];
  /** 可选的内联复核弹窗回调（P2.5 接入） */
  onReviewProposed?: (node: { id: string; title: string; meetingId: string | null }) => void;
  onBindUnowned?: (commitment: { id: string; text: string; rawName: string | null; meetingId: string | null }) => void;
  /** 外部刷新触发器（复核完成后自增以重载） */
  refreshKey?: number;
  readOnly?: boolean;
  sharedData?: TopicBriefsResponse | null;
  sharedError?: string | null;
  /** 加载完成后若议题为空或报错，通知外层（用于默认 tab 自动回落） */
  onEmptyOrError?: () => void;
  /** 初始筛选（「核」视图默认落在待复核） */
  initialFilter?: TopicFilter;
  /** 待复核总数（待确认关系 + 无主承诺）变化时回调 */
  onPendingCount?: (n: number) => void;
}

export type TopicFilter = 'all' | 'review' | 'tension' | 'chronic';

export function TopicBriefsView({
  targetKind,
  targetId,
  transcriptTurns,
  onReviewProposed,
  onBindUnowned,
  refreshKey = 0,
  readOnly = false,
  sharedData,
  sharedError,
  onEmptyOrError,
  initialFilter = 'all',
  onPendingCount,
}: TopicBriefsViewProps) {
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const [response, setData] = useState<TopicBriefsResponse | null>(null);
  const candidate = readOnly ? sharedData : response;
  const data = candidate?.targetId === targetId && candidate?.targetKind === targetKind ? candidate : null;
  const requestId = useRef(0);
  const onEmptyOrErrorRef = useRef(onEmptyOrError);
  onEmptyOrErrorRef.current = onEmptyOrError;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<TopicFilter>(initialFilter);
  const [visibleLimit, setVisibleLimit] = useState(20);
  const [inlineTarget, setInlineTarget] = useState<InlineReviewTarget | null>(null);
  const [showFolded, setShowFolded] = useState(false);

  const load = useCallback(async () => {
    const request = ++requestId.current;
    if (readOnly) { setLoading(false); setError(sharedError ?? (!sharedData ? '分享议题数据暂不可用' : null)); return; }
    if (!targetId) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res =
        targetKind === 'meeting'
          ? await meetingV1Api.getMeetingTopics(targetId)
          : await meetingV1Api.getScopeTopics(targetId);
      if (request === requestId.current) {
        setData(res);
        if (res.meta?.display_state === 'empty' || (res.topics?.length ?? 0) === 0) {
          onEmptyOrErrorRef.current?.();
        }
      }
    } catch (e: any) {
      if (request !== requestId.current) return;
      setError(e?.message || '议题数据加载失败');
      setData(null);
      onEmptyOrErrorRef.current?.();
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  }, [targetKind, targetId, readOnly, sharedData, sharedError]);

  useEffect(() => {
    void load();
    return () => { requestId.current++; };
  }, [load, refreshKey]);

  const pendingCountForCallback = data
    ? Math.max(0, Number(data.meta?.proposed_relation_count ?? 0)) + Math.max(0, data.pendingUnownedCount ?? 0)
    : null;
  useEffect(() => {
    if (pendingCountForCallback != null) onPendingCount?.(pendingCountForCallback);
  }, [pendingCountForCallback, onPendingCount]);

  const filteredTopics = useMemo(() => {
    const list = data?.topics ?? [];
    if (filter === 'review') return list.filter((t) => t.needsReview || t.proposedRelationCount > 0 || t.unownedCount > 0);
    if (filter === 'tension') return list.filter((t) => t.hasTension);
    if (filter === 'chronic') return list.filter((t) => t.hasChronicQuestion);
    return list;
  }, [data, filter]);
  // G6.1：小议程项与「其他」折叠在列表末尾
  const mainTopics = useMemo(() => filteredTopics.filter((t) => !t.minor && t.kind !== 'other'), [filteredTopics]);
  const foldedTopics = useMemo(() => filteredTopics.filter((t) => t.minor || t.kind === 'other'), [filteredTopics]);

  if (!targetId) {
    return (
      <div style={emptyBoxStyle}>
        请先选择一个{targetKind === 'meeting' ? '会议' : '具体 Scope（项目 / 客户 / 主题）'}，以按议题查看横向脉络。
      </div>
    );
  }

  if (loading && !data) {
    return <div style={emptyBoxStyle}>正在按 L1/L2 关系与 L3 视图聚合议题脉络（零 LLM 耗时）…</div>;
  }

  if (error) {
    return (
      <div style={{ ...emptyBoxStyle, borderColor: 'rgba(220,38,38,0.35)', color: '#b91c1c' }}>
        <div>议题视图暂不可用：{error}</div>
        <button type="button" onClick={() => void load()} style={{ marginTop: 10, padding: '5px 12px', cursor: 'pointer' }}>
          重试
        </button>
      </div>
    );
  }

  const meta = data?.meta ?? { source: 'unknown', freshness: null, display_state: 'empty', proposed_relation_count: 0 };
  const isDegraded = meta.display_state === 'degraded';
  const isEmpty = meta.display_state === 'empty' || (data?.topics.length ?? 0) === 0;
  const pendingTotal = Math.max(0, Number(meta.proposed_relation_count ?? 0)) + Math.max(0, data?.pendingUnownedCount ?? 0);
  // 手机端：标题 + 指示条整行去掉（二级 tab 已写明「议题脉络」），只有降级/引文偏低时才露出一颗提示；
  // 待复核数并进筛选按钮。
  const mobileShowsMeta = isDegraded || (meta.quote_hit_rate ?? 1) < 0.7;

  return (
    <div data-testid="topic-briefs-view" style={{ display: 'flex', flexDirection: 'column', gap: isMobile ? 10 : 16, maxWidth: 940 }}>
      {/* 顶部标题 + ViewMeta 指示条（桌面） */}
      {isMobile ? (mobileShowsMeta && (
        <ViewMetaBar
          meta={meta}
          sourceRefs={['v_decision_lineage', 'v_commitment_ledger', 'v_question_ledger']}
          unownedCount={data?.pendingUnownedCount ?? 0}
          compact
          quiet
          style={{ alignSelf: 'flex-start' }}
          onOpenReview={readOnly ? undefined : () => navigate(relationReviewLink(targetKind === 'meeting' ? targetId : null))}
        />
      )) : (
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <div style={{ fontFamily: 'var(--mono, monospace)', fontSize: 10.5, color: 'var(--ink-4, #94a3b8)', letterSpacing: '0.12em', textTransform: 'uppercase' }}>
            TOPIC-FIRST · {targetKind === 'meeting' ? '单场议题脉络' : 'Scope 跨会议议题聚合'}
          </div>
          <h2 style={{ margin: '4px 0 0', fontFamily: 'var(--serif, Georgia, serif)', fontSize: 22, fontWeight: 500, color: 'var(--ink, #111827)' }}>
            {targetKind === 'scope' && data?.title ? `${data.title} · 议题总览` : '议题总览'}
          </h2>
        </div>
        <ViewMetaBar
          meta={meta}
          sourceRefs={['v_decision_lineage', 'v_commitment_ledger', 'v_question_ledger']}
          unownedCount={data?.pendingUnownedCount ?? 0}
          onOpenReview={readOnly ? undefined : () => navigate(relationReviewLink(targetKind === 'meeting' ? targetId : null))}
        />
      </div>
      )}

      {/* 降级状态防御横幅 */}
      {isDegraded && (
        <div
          data-testid="topic-degraded-banner"
          style={{
            padding: '10px 14px',
            borderRadius: 8,
            border: '1px solid rgba(245,158,11,0.45)',
            background: 'rgba(245,158,11,0.10)',
            color: '#92400e',
            fontSize: 12.5,
            lineHeight: 1.5,
          }}
        >
          当前议题视图处于<strong>降级展示模式</strong>（数据含旧版非 staged 来源或引文命中率偏低）。所有 L3 确定性台账均已完整保留，建议结合原话锚点核验关键结论。
        </div>
      )}

      {/* 筛选栏 */}
      {!isEmpty && (
        <div
          className={isMobile ? 'mp-scroll-h' : undefined}
          style={{
            display: 'flex', alignItems: 'center', gap: 6,
            flexWrap: isMobile ? 'nowrap' : 'wrap',
            ...(isMobile ? { overflowX: 'auto' as const, WebkitOverflowScrolling: 'touch' as const, margin: '0 -16px', padding: '0 16px' } : {}),
          }}
        >
          {([
            { id: 'all', label: `${isMobile ? '全部' : '全部议题'} (${data?.topics.filter((t) => t.kind !== 'other').length ?? 0})` },
            { id: 'review', label: isMobile ? (pendingTotal > 0 ? `待复核 ${pendingTotal}` : '待复核') : '待复核 / 无主' },
            { id: 'tension', label: '有分歧张力' },
            { id: 'chronic', label: '含顽疾问题' },
          ] as Array<{ id: TopicFilter; label: string }>).map((f) => {
            const active = filter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                style={{
                  padding: isMobile ? '3px 10px' : '5px 11px',
                  borderRadius: 999,
                  flexShrink: 0,
                  whiteSpace: 'nowrap',
                  border: `1px solid ${active ? 'var(--ink, #111827)' : isMobile ? 'transparent' : 'var(--line, #e2e8f0)'}`,
                  background: active ? 'var(--ink, #111827)' : isMobile ? 'var(--paper-2, #f1f5f9)' : 'var(--paper, #fff)',
                  color: active ? 'var(--paper, #fff)' : 'var(--ink-2, #475569)',
                  fontSize: isMobile ? 11.5 : 12,
                  cursor: 'pointer',
                }}
              >
                {f.label}
              </button>
            );
          })}
        </div>
      )}

      {/* 空数据防御 */}
      {isEmpty ? (
        <div data-testid="topic-empty-state" style={emptyBoxStyle}>
          当前范围内尚未抽取到议题节点（决议、承诺、假设、未决问题或张力）。运行会议分析流水线后，议题脉络将自动聚合呈现。
        </div>
      ) : filteredTopics.length === 0 ? (
        <div style={emptyBoxStyle}>当前筛选条件下没有匹配的议题，请切换回「全部议题」。</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {[...mainTopics.slice(0, visibleLimit), ...(showFolded ? foldedTopics : [])].map((topic, i) => (
            <TopicBriefCard
              key={targetKind + '/' + targetId + '/' + topic.id}
              topic={topic}
              readOnly={readOnly}
              defaultExpanded={i === 0}
              meetingId={targetKind === 'meeting' ? targetId : null}
              scopeId={targetKind === 'scope' ? targetId : null}
              transcriptTurns={transcriptTurns}
              sourceExcerpts={data?.sourceExcerpts}
              sourceTurnPreviews={data?.sourceTurnPreviews}
              alternativeSourceTurns={data?.alternativeSourceTurns}
              onReviewProposed={
                readOnly ? undefined : onReviewProposed ??
                ((node) =>
                  setInlineTarget({
                    kind: 'proposed',
                    nodeId: node.id,
                    title: node.title,
                    meetingId: node.meetingId,
                  }))
              }
              onBindUnowned={
                readOnly ? undefined : onBindUnowned ??
                ((cmt) =>
                  setInlineTarget({
                    kind: 'unowned',
                    commitmentId: cmt.id,
                    text: cmt.text,
                    rawName: cmt.rawName,
                    meetingId: cmt.meetingId,
                  }))
              }
            />
          ))}
          {foldedTopics.length > 0 && (
            <button
              type="button"
              data-testid="topic-folded-toggle"
              onClick={() => { setShowFolded((v) => !v); setVisibleLimit((n) => Math.max(n, mainTopics.length)); }}
              style={{
                alignSelf: 'flex-start',
                padding: '6px 12px',
                borderRadius: 8,
                border: '1px dashed var(--line, #cbd5e1)',
                background: 'transparent',
                color: 'var(--ink-2, #334155)',
                fontSize: 12.5,
                cursor: 'pointer',
              }}
            >
              {showFolded ? '收起' : '展开'}小议程与其他（{foldedTopics.length}）
            </button>
          )}
          {mainTopics.length > visibleLimit && (
            <button
              type="button"
              onClick={() => setVisibleLimit((n) => n + 20)}
              style={{
                alignSelf: 'center',
                padding: '7px 16px',
                borderRadius: 999,
                border: '1px solid var(--line, #cbd5e1)',
                background: 'var(--paper, #fff)',
                color: 'var(--ink-2, #334155)',
                fontSize: 12.5,
                cursor: 'pointer',
              }}
            >
              展开更多议题（已显示 {visibleLimit} / {mainTopics.length}）
            </button>
          )}
        </div>
      )}

      {!readOnly && inlineTarget && (
        <InlineReviewModal
          target={inlineTarget}
          onClose={() => setInlineTarget(null)}
          onCompleted={() => { void load(); }}
        />
      )}
    </div>
  );
}

const emptyBoxStyle: React.CSSProperties = {
  padding: '28px 24px',
  borderRadius: 10,
  border: '1px dashed var(--line, #cbd5e1)',
  background: 'var(--paper-2, #f8fafc)',
  color: 'var(--ink-3, #64748b)',
  fontSize: 13,
  lineHeight: 1.6,
};
