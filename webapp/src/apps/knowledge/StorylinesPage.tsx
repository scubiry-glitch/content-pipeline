import { graphHref } from './storylineNavigation';
import {LineRouting} from './LineRouting';
import { knowledgeReturn, withKnowledgeReturn } from '../../shared/knowledgeReturn';
import { useLocation } from 'react-router-dom';
// webapp/src/apps/knowledge/StorylinesPage.tsx
// App 2 · 故事线列表（专题 / 时间流）与故事线详情（8 个视图 + 目标确认）（ADR-006 A3.4）
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Copy } from 'lucide-react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useKnowledgeShell } from './KnowledgeShell';
import { useWorkspaceContext, WorkspaceAccessNotice, extractHttpStatus } from '../../shared';
import { ContentSkeleton } from '../../shared/LoadingFrame';
import { ViewMetaBar } from '../../shared/ViewMetaBar';
import type { ViewMeta } from '../../shared/viewMeta';
import { DIAGNOSTIC_BY_KEY, type GraphLineSummary } from './graphModel';
import { knowledgeApi } from './knowledgeApi';
import { KnowledgeNavBar } from './KnowledgeNavBar';
import {
  KbStorylineInfographicPanel,
  KbStorylineMemberAdder,
  KbStorylineSummaryCard,
} from './KbStorylineEnhancements';
import { formatPivotCellLabel, type KnowledgeSourceKind } from './pivotModel';
import { SOURCE_KINDS, isSourceKind } from './sourceKinds';
import {
  storiesApi,
  type Detail as RichStorylineDetail,
  type StoryContext,
  type StreamEvent,
  type StorylineStagesStep,
} from './storiesApi';
import { StorylineDetailView } from './StorylineDetailView';
import {
  parseDetailTab,
  mergeMemberDates,
  sortStorylines,
  type StorylineCausalEdge,
  type StorylineConsensusItem,
  type StorylineDetailData,
  type StorylineGoalView,
  type StorylineListMode,
} from './storylinesModel';

const STREAM_DOT_COLOR: Record<KnowledgeSourceKind, string> = {
  document: 'var(--kb-series-2, #2563eb)',
  meeting_question: 'var(--kb-series-1, #059669)',
  discussion: 'var(--kb-series-3, #d97706)',
  meeting_signal: 'var(--kb-rose, #9f1239)',
};

const STREAM_SOFT_BG: Record<KnowledgeSourceKind, string> = {
  document: 'var(--kb-accent-soft)',
  meeting_question: 'var(--kb-sage-soft)',
  discussion: 'var(--kb-amber-soft)',
  meeting_signal: 'var(--kb-rose-soft, #fff1f2)',
};

/** 每个时间流事件最多直接展示的故事线标签数，其余折叠为「+N」 */
const STREAM_TAG_LIMIT = 3;

export function StorylinesPage() {
  const { basePath } = useKnowledgeShell();
  const { workspaceId } = useWorkspaceContext();
  const [params, setParams] = useSearchParams();
  const mode: StorylineListMode = params.get('view') === 'stream' ? 'stream' : 'topic';
  const sourceParam = params.get('source');
  const source: '' | KnowledgeSourceKind =
    isSourceKind(sourceParam) ? sourceParam : '';
  const tierParam = params.get('tier');
  const tier: '' | 'high' | 'mid' | 'low' =
    tierParam === 'high' || tierParam === 'mid' || tierParam === 'low' ? tierParam : '';
  const scopeId = params.get('scopeId') || undefined;
  const rawPage = Number(params.get('page') ?? 1);
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1;
  const [q, setQ] = useState(params.get('q') ?? '');

  const storyCtx: StoryContext | null = useMemo(
    () => (workspaceId ? { workspaceId, scopeId, source: source || undefined } : null),
    [workspaceId, scopeId, source],
  );

  const [items, setItems] = useState<GraphLineSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [streamEvents, setStreamEvents] = useState<StreamEvent[]>([]);
  const [streamTotal, setStreamTotal] = useState(0);
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    if (mode === 'stream' && storyCtx) {
      storiesApi
        .list(storyCtx, true, q.trim(), tier, (page - 1) * 30, controller.signal)
        .then((res) => {
          if (cancelled || controller.signal.aborted) return;
          setStreamEvents((res.data.items as StreamEvent[]) ?? []);
          setStreamTotal(res.data.total ?? 0);
          setMeta(res.meta);
        })
        .catch((e) => {
          if (!cancelled && !controller.signal.aborted) setError(String(e?.message ?? e));
        })
        .finally(() => {
          if (!cancelled && !controller.signal.aborted) setLoading(false);
        });
    } else {
      knowledgeApi
        .listStorylines({ q: q.trim() || undefined, source: source || undefined, limit: 100 })
        .then((res) => {
          if (cancelled) return;
          setItems(res.data.items);
          setTotal(res.data.total);
          setMeta(res.meta);
        })
        .catch((e) => {
          if (!cancelled) setError(String(e?.message ?? e));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [workspaceId, storyCtx, mode, q, source, tier, page]);

  const ordered = useMemo(() => {
    const filtered = tier ? items.filter((l) => l.signal.tier === tier) : items;
    return sortStorylines(filtered, mode);
  }, [items, tier, mode]);

  const updateParam = (key: string, val: string | null) => {
    const next = new URLSearchParams(params);
    if (key !== 'page') next.delete('page');
    if (!val) next.delete(key);
    else next.set(key, val);
    setParams(next, { replace: false });
  };

  return (
    <div style={{ padding: '24px 16px', maxWidth: 1280, margin: '0 auto' }}>
      <KnowledgeNavBar />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <h1 style={{ fontSize: 22, margin: 0 }}>故事线列表</h1>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <ViewMetaBar meta={meta} compact quiet />
          <Link to={`${basePath}/timeline`} style={{ fontSize: 13, color: 'var(--kb-accent)', textDecoration: 'none' }}>
            泳道时间轴 →
          </Link>
          <Link to={graphHref('index', scopeId)} style={{ fontSize: 13, color: 'var(--kb-accent)', textDecoration: 'none' }}>
            图谱树 →
          </Link>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 14 }}>
        <div style={{ display: 'inline-flex', border: '1px solid var(--kb-line, #d1d5db)', borderRadius: 6, overflow: 'hidden' }}>
          <button
            type="button"
            onClick={() => updateParam('view', null)}
            style={{
              padding: '6px 12px',
              border: 'none',
              cursor: 'pointer',
              fontSize: 13,
              background: mode === 'topic' ? 'var(--kb-accent, #2563eb)' : 'var(--kb-surface, #fff)',
              color: mode === 'topic' ? 'var(--kb-on-accent, #fff)' : 'var(--kb-ink-2, #374151)',
              fontWeight: mode === 'topic' ? 600 : 400,
            }}
          >
            专题视图
          </button>
          <button
            type="button"
            onClick={() => updateParam('view', 'stream')}
            style={{
              padding: '6px 12px',
              border: 'none',
              borderLeft: '1px solid var(--kb-line, #d1d5db)',
              cursor: 'pointer',
              fontSize: 13,
              background: mode === 'stream' ? 'var(--kb-accent, #2563eb)' : 'var(--kb-surface, #fff)',
              color: mode === 'stream' ? 'var(--kb-on-accent, #fff)' : 'var(--kb-ink-2, #374151)',
              fontWeight: mode === 'stream' ? 600 : 400,
            }}
          >
            时间流视图
          </button>
        </div>

        <input
          type="search"
          aria-label="搜索故事线"
          placeholder={mode === 'stream' ? '按来源标题或关键词筛选…' : '按故事线标题筛选…'}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', width: 220, fontSize: 13 }}
        />

        <select
          aria-label="来源类型筛选"
          value={source}
          onChange={(e) => updateParam('source', e.target.value || null)}
          style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', fontSize: 13, background: 'var(--kb-surface, #fff)' }}
        >
          <option value="">全部来源</option>
          <option value="document">文档</option>
          <option value="meeting_question">会议问题</option>
          <option value="discussion">群讨论</option>
          <option value="meeting_signal">会议信号</option>
        </select>

        <select
          aria-label="信号等级筛选"
          value={tier}
          onChange={(e) => updateParam('tier', e.target.value || null)}
          style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', fontSize: 13, background: 'var(--kb-surface, #fff)' }}
        >
          <option value="">全部信号</option>
          <option value="high">高信号</option>
          <option value="mid">中信号</option>
          <option value="low">低信号</option>
        </select>

        <span style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginLeft: 'auto' }}>
          {mode === 'stream' ? `共 ${streamTotal} 个时间流来源` : `共 ${tier ? ordered.length : total} 条故事线`}
        </span>
      </div>

      {error && <div role="alert" style={{ color: 'var(--kb-rose)', fontSize: 13, marginBottom: 12 }}>加载失败：{error}</div>}
      {loading && (mode === 'stream' ? streamEvents.length === 0 : items.length === 0) && (
        <div
          aria-busy="true"
          aria-label="正在加载故事线"
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(340px, 100%), 1fr))', gap: 12 }}
        >
          {Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              style={{
                border: '1px solid var(--kb-line)',
                borderRadius: 10,
                padding: 14,
                background: 'var(--kb-surface)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <span style={{ height: 14, width: '62%', borderRadius: 6, background: 'var(--kb-surface-2)' }} />
              <span style={{ height: 12, width: '88%', borderRadius: 6, background: 'var(--kb-surface-2)' }} />
              <span style={{ display: 'flex', gap: 6 }}>
                <span style={{ height: 16, width: 52, borderRadius: 999, background: 'var(--kb-surface-2)' }} />
                <span style={{ height: 16, width: 64, borderRadius: 999, background: 'var(--kb-surface-2)' }} />
              </span>
            </div>
          ))}
        </div>
      )}

      {mode === 'stream' ? (
        <>
          {!loading && !error && streamEvents.length === 0 && (
            <div style={{ color: 'var(--kb-ink-3)', fontSize: 13, border: '1px dashed var(--kb-line)', borderRadius: 10, padding: 24, textAlign: 'center', background: 'var(--kb-surface)' }}>
              <div>当前筛选条件下暂无时间流记录。</div>
              {(q.trim() || source || tier) && (
                <button
                  type="button"
                  onClick={() => {
                    setQ('');
                    const next = new URLSearchParams(params);
                    next.delete('source');
                    next.delete('tier');
                    next.delete('page');
                    setParams(next);
                  }}
                  style={{ marginTop: 10, padding: '6px 12px', fontSize: 12.5, fontWeight: 600, border: '1px solid var(--kb-accent)', background: 'var(--kb-accent-soft)', color: 'var(--kb-accent)', cursor: 'pointer' }}
                >
                  清除筛选条件
                </button>
              )}
            </div>
          )}

          {streamEvents.length > 0 && (
            <section
              aria-label="故事线时间流"
              style={{
                border: '1px solid var(--kb-line, #e5e7eb)',
                borderRadius: 12,
                padding: '16px 16px 14px',
                background: 'var(--kb-surface, #fff)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 14, paddingBottom: 10, borderBottom: '1px solid var(--kb-line-soft)', fontSize: 12, color: 'var(--kb-ink-3)' }}>
                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                  {SOURCE_KINDS.map((k) => (
                    <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <span style={{ width: 8, height: 8, borderRadius: '50%', background: STREAM_DOT_COLOR[k], display: 'inline-block' }} />
                      {formatPivotCellLabel('nodeType', k)}
                    </span>
                  ))}
                </div>
              </div>

              <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' }}>
                {streamEvents.map((ev, idx) => {
                  const isLast = idx === streamEvents.length - 1;
                  const dotColor = STREAM_DOT_COLOR[ev.kind] ?? 'var(--kb-accent, #2563eb)';
                  const softBg = STREAM_SOFT_BG[ev.kind] ?? 'var(--kb-accent-soft, #eff6ff)';
                  return (
                    <li
                      key={ev.key}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'minmax(74px, 94px) 24px 1fr',
                        gap: '0 10px',
                        alignItems: 'stretch',
                      }}
                    >
                      <time
                        style={{
                          paddingTop: 10,
                          textAlign: 'right',
                          fontSize: 12,
                          fontWeight: 600,
                          fontVariantNumeric: 'tabular-nums',
                          color: ev.at ? 'var(--kb-ink-2, #4b5563)' : 'var(--kb-ink-3, #6b7280)',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {ev.at ? ev.at.slice(0, 10) : '日期未记录'}
                      </time>

                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                        <span
                          style={{
                            width: 11,
                            height: 11,
                            borderRadius: '50%',
                            background: dotColor,
                            border: '2px solid var(--kb-surface, #fff)',
                            boxShadow: '0 0 0 2px var(--kb-line, #e5e7eb)',
                            marginTop: 13,
                            flexShrink: 0,
                          }}
                        />
                        {!isLast && (
                          <span
                            aria-hidden="true"
                            style={{
                              width: 2,
                              flex: 1,
                              minHeight: 22,
                              background: 'var(--kb-line, #e5e7eb)',
                              marginTop: 4,
                            }}
                          />
                        )}
                      </div>

                      <div
                        style={{
                          marginBottom: isLast ? 0 : 12,
                          padding: '10px 12px',
                          borderRadius: 8,
                          border: '1px solid var(--kb-line-soft, #f3f4f6)',
                          borderLeft: `3px solid ${dotColor}`,
                          background: 'var(--kb-surface-2, #f9fafb)',
                          minWidth: 0,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
                          <span style={{ fontSize: 11, padding: '1px 7px', borderRadius: 999, background: softBg, color: dotColor, fontWeight: 600 }}>
                            {formatPivotCellLabel('nodeType', ev.kind)}
                          </span>
                          {ev.signalTier && (
                            <span style={{ fontSize: 11, padding: '1px 7px', borderRadius: 999, background: 'var(--kb-surface, #fff)', border: '1px solid var(--kb-line, #e5e7eb)', color: 'var(--kb-ink-2, #4b5563)' }}>
                              {formatPivotCellLabel('signalTier', ev.signalTier)}
                            </span>
                          )}
                          {ev.pinned && (
                            <span style={{ fontSize: 11, padding: '1px 7px', borderRadius: 999, background: 'var(--kb-amber-soft, #fef3c7)', color: 'var(--kb-amber, #b45309)', fontWeight: 600 }}>
                              关键
                            </span>
                          )}
                        </div>

                        <Link
                          to={`${basePath}/nodes/${encodeURIComponent(ev.id)}?kind=${encodeURIComponent(ev.kind)}`}
                          style={{
                            display: 'inline-block',
                            fontSize: 14,
                            fontWeight: 600,
                            color: 'var(--kb-ink, #111827)',
                            textDecoration: 'none',
                            lineHeight: 1.45,
                            overflowWrap: 'anywhere',
                          }}
                        >
                          {ev.title || ev.id}
                        </Link>

                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 8 }}>
                          {ev.lines.length > 0 ? (
                            <>
                              {ev.lines.slice(0, STREAM_TAG_LIMIT).map((l) => (
                                <Link
                                  key={l.key}
                                  to={`${basePath}/storylines/${encodeURIComponent(l.key)}`}
                                  style={{
                                    fontSize: 12,
                                    padding: '2px 8px',
                                    borderRadius: 999,
                                    background: 'var(--kb-accent-soft)',
                                    color: 'var(--kb-accent)',
                                    textDecoration: 'none',
                                    fontWeight: 500,
                                  }}
                                >
                                  {l.label} →
                                </Link>
                              ))}
                              {ev.lines.length > STREAM_TAG_LIMIT && (
                                <span style={{ fontSize: 11, color: 'var(--kb-ink-3)' }}>
                                  +{ev.lines.length - STREAM_TAG_LIMIT}
                                </span>
                              )}
                            </>
                          ) : (
                            <span style={{ fontSize: 11, color: 'var(--kb-ink-4)' }}>待归属</span>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>

              {(streamTotal > 30 || page > 1) && (
                <nav aria-label="时间流分页" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--kb-line-soft, #f3f4f6)', fontSize: 12 }}>
                  <span style={{ color: 'var(--kb-ink-3, #6b7280)' }}>
                    第 {page} 页 · 共 {streamTotal} 条
                  </span>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      disabled={page <= 1 || loading}
                      onClick={() => updateParam('page', page - 1 <= 1 ? null : String(page - 1))}
                      style={{ padding: '5px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', background: 'var(--kb-surface, #fff)', color: 'var(--kb-ink, #111827)', cursor: page <= 1 ? 'default' : 'pointer', opacity: page <= 1 ? 0.5 : 1 }}
                    >
                      上一页
                    </button>
                    <button
                      type="button"
                      disabled={page * 30 >= streamTotal || loading}
                      onClick={() => updateParam('page', String(page + 1))}
                      style={{ padding: '5px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', background: 'var(--kb-surface, #fff)', color: 'var(--kb-ink, #111827)', cursor: page * 30 >= streamTotal ? 'default' : 'pointer', opacity: page * 30 >= streamTotal ? 0.5 : 1 }}
                    >
                      下一页
                    </button>
                  </div>
                </nav>
              )}
            </section>
          )}
        </>
      ) : (
        <>
          {!loading && !error && ordered.length === 0 && (
            <div style={{ color: 'var(--kb-ink-3)', fontSize: 13, border: '1px dashed var(--kb-line)', borderRadius: 8, padding: 20, textAlign: 'center' }}>
              {q.trim() || source || tier ? (
                <>
                  <div>当前筛选条件下暂无匹配的故事线。</div>
                  <button
                    type="button"
                    onClick={() => {
                      setQ('');
                      const next = new URLSearchParams(params);
                      next.delete('source');
                      next.delete('tier');
                      next.delete('page');
                      setParams(next);
                    }}
                    style={{ marginTop: 10, padding: '6px 12px', fontSize: 12.5, fontWeight: 600, border: '1px solid var(--kb-accent)', background: 'var(--kb-accent-soft)', color: 'var(--kb-accent)', cursor: 'pointer' }}
                  >
                    清除筛选条件
                  </button>
                </>
              ) : (
                <>
                  <div>本工作区还没有素材，先入库文档。</div>
                  <Link
                    to={`${basePath}/ingest-board`}
                    style={{ display: 'inline-block', marginTop: 10, padding: '6px 12px', fontSize: 12.5, fontWeight: 600, border: '1px solid var(--kb-accent)', background: 'var(--kb-accent-soft)', color: 'var(--kb-accent)', textDecoration: 'none' }}
                  >
                    去入库看板 →
                  </Link>
                </>
              )}
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(340px, 100%), 1fr))', gap: 12 }}>
            {ordered.map((line) => {
              const warnFlags = line.flags.filter((f) => DIAGNOSTIC_BY_KEY[f]?.tone === 'warn');
              const summary = (line as { summary?: string | null }).summary;
              return (
                <Link
                  key={line.key}
                  to={`${basePath}/storylines/${encodeURIComponent(line.key)}`}
                  style={{
                    display: 'block',
                    textDecoration: 'none',
                    color: 'inherit',
                    border: '1px solid var(--kb-line)',
                    borderRadius: 10,
                    padding: 14,
                    background: 'var(--kb-surface)',
                    // 低信号降权：降低透明度，让高信号卡片先被看到
                    opacity: line.signal.tier === 'low' ? 0.62 : 1,
                  }}
                >
                  <strong style={{ display: 'block', fontSize: 15, color: 'var(--kb-ink)', lineHeight: 1.45 }}>
                    {line.label}
                  </strong>
                  {summary && (
                    <p
                      style={{
                        margin: '6px 0 0',
                        fontSize: 12.5,
                        color: 'var(--kb-ink-2)',
                        lineHeight: 1.5,
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                      }}
                    >
                      {summary}
                    </p>
                  )}
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 10 }}>
                    <span style={{ fontSize: 11, padding: '1px 7px', borderRadius: 999, background: 'var(--kb-accent-soft)', color: 'var(--kb-accent)', fontWeight: 600 }}>
                      {formatPivotCellLabel('signalTier', line.signal.tier)}
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--kb-ink-3)' }}>{line.memberCount} 份证据</span>
                    {warnFlags.map((f) => (
                      <span
                        key={f}
                        style={{
                          fontSize: 11,
                          padding: '1px 7px',
                          borderRadius: 999,
                          background: 'var(--kb-amber-soft)',
                          color: 'var(--kb-amber)',
                          fontWeight: 600,
                        }}
                      >
                        {DIAGNOSTIC_BY_KEY[f]?.label ?? f}
                      </span>
                    ))}
                  </div>
                </Link>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

export function StorylineDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { workspaceId } = useWorkspaceContext();
  return <StorylineDetailContent key={`${workspaceId ?? ''}/${id ?? ''}`} />;
}

function StorylineDetailContent() {
  const { basePath } = useKnowledgeShell();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { workspaceId } = useWorkspaceContext();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const back = knowledgeReturn(params);
  // 兼容旧 8 视图 URL：timeline/causality → timeline_causal，fiveW2H/consensus/factCheck → analysis
  const activeTab = parseDetailTab(params.get('tab'));

  const [detail, setDetail] = useState<StorylineDetailData | null>(null);
  const [richDetail, setRichDetail] = useState<RichStorylineDetail | null>(null);
  // /storylines/:key 的成员不带 at，信息图勾选面板用 richDetail 的日期补齐
  const infographicMembers = useMemo(
    () => (detail ? mergeMemberDates(detail.members, richDetail?.members) : []),
    [detail, richDetail],
  );
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [goal, setGoal] = useState<StorylineGoalView | null>(null);
  const [causalityEdges, setCausalityEdges] = useState<StorylineCausalEdge[]>([]);
  const [consensusItems, setConsensusItems] = useState<StorylineConsensusItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [savingGoal, setSavingGoal] = useState(false);
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [showInfographic, setShowInfographic] = useState(false);
  const [stagesBusy, setStagesBusy] = useState(false);
  const [stagesNote, setStagesNote] = useState<string | null>(null);
  const [modelStages, setModelStages] = useState<StorylineStagesStep[] | null>(null);

  const scopeId = params.get('scopeId') || undefined;
  const storyCtx: StoryContext | null = useMemo(
    () => (workspaceId ? { workspaceId, scopeId } : null),
    [workspaceId, scopeId],
  );

  const load = useCallback(() => {
    if (!id) return;
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setErrorStatus(null);
    knowledgeApi
      .getStorylineDetail(id, storyCtx ?? undefined)
      .then((res) => {
        if (cancelled) return;
        setRichDetail(null);
        setDetail(res.data);
        setMeta(res.meta);
        setModelStages(null);
        setStagesNote(null);
        // 并发读取目标、因果、共识与 /detail 完整分析（局部失败安全降级）
        knowledgeApi.getStorylineGoal(id).then((g) => { if (!cancelled) setGoal(g.goal); }).catch(() => {});
        if (storyCtx) {
          storiesApi
            .detail(storyCtx, id, controller.signal)
            .then((r) => { if (!cancelled) setRichDetail(r.data); })
            .catch(() => { if (!cancelled) setRichDetail(null); });
        }
        if (/^[0-9a-f-]{36}$/i.test(id)) {
          knowledgeApi.getStorylineCausality(id).then((c: any) => {
            if (!cancelled) setCausalityEdges(Array.isArray(c?.edges) ? c.edges : []);
          }).catch(() => {});
        }
        knowledgeApi.getConsensus(res.data.label).then((c: any) => {
          if (!cancelled) {
            const list = Array.isArray(c?.positions) ? c.positions : Array.isArray(c?.items) ? c.items : [];
            setConsensusItems(list);
          }
        }).catch(() => {});
      })
      .catch((e) => {
        if (!cancelled) {
          setError(String(e?.message ?? e));
          setErrorStatus(extractHttpStatus(e));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [workspaceId, id, storyCtx]);

  useEffect(() => load(), [load]);

  const handleSaveGoal = async (goalText: string, confirmed: boolean) => {
    if (!id) return;
    setSavingGoal(true);
    setFeedback(null);
    try {
      if (storyCtx && richDetail?.editable) {
        await storiesApi.save(storyCtx, id, 'goal', {
          text: goalText,
          revision: richDetail.goal.revision,
        });
      }
      const res = await knowledgeApi.saveStorylineGoal(id, goalText, confirmed).catch(() => null);
      if (res?.record) setGoal(res.record);
      setFeedback('已保存');
      load();
    } catch (e: any) {
      setFeedback(`保存目标失败：${e?.message ?? String(e)}`);
    } finally {
      setSavingGoal(false);
    }
  };

  const handleRemoveMember = async (kind: 'document' | 'discussion' | 'meeting_question' | 'meeting_signal', memberId: string) => {
    if (!id || !storyCtx) return;
    const key = `${kind}:${memberId}`;
    setRemovingKey(key);
    setFeedback(null);
    try {
      await storiesApi.save(storyCtx, id, 'members', { kind, id: memberId, included: false });
      setFeedback('已移出');
      load();
    } catch (e: any) {
      setFeedback(`移出成员失败：${e?.message ?? String(e)}`);
    } finally {
      setRemovingKey(null);
    }
  };

  // 旧模型按时间组返回摘要，业务阶段标题由 evolution 提供。
  const handleNameStages = async () => {
    if (!storyCtx || !id || stagesBusy) return;
    setStagesBusy(true);
    setStagesNote(null);
    try {
      const view = (await storiesApi.stages(storyCtx, id, 'POST')).data;
      if (view.status === 'generated' || view.status === 'cached') {
        setModelStages(view.steps);
        setStagesNote(view.status === 'cached' ? '已生成（缓存）' : '已生成');
      } else if (view.status === 'disabled') {
        setStagesNote('时间组摘要未开启。');
      } else if (view.status === 'failed') {
        setStagesNote('时间组摘要失败，可继续查看原始时间线。');
      } else if (view.status === 'changed') {
        setStagesNote('生成期间本线成员发生变化，请重试。');
      } else {
        setStagesNote('本线暂无可生成摘要的时间组。');
      }
    } catch (e: any) {
      setStagesNote(`时间组摘要失败：${e?.message ?? String(e)}`);
    } finally {
      setStagesBusy(false);
    }
  };

  return (
    <div style={{ padding: '24px 16px', maxWidth: 1200, margin: '0 auto' }}>
      <KnowledgeNavBar />
      <div style={{ marginBottom: 10 }}>
        <Link to={back?.to ?? `${basePath}/storylines?line=${encodeURIComponent(id ?? '')}${scopeId ? '&scopeId=' + encodeURIComponent(scopeId) : ''}`} style={{ fontSize: 13, color: 'var(--kb-ink-2, #4b5563)', textDecoration: 'none' }}>
          ← 返回{back?.label ?? '故事线'}
        </Link>
      </div>

      {id&&storyCtx&&<LineRouting ctx={storyCtx} line={id} key={JSON.stringify([storyCtx,id])}/>}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <h1 style={{ fontSize: 22, margin: 0, overflowWrap: 'anywhere' }}>{detail?.label ?? id}</h1>
          {id && (
            <button
              type="button"
              aria-label="复制故事线标识"
              title={`复制标识：${id}`}
              onClick={() => {
                void navigator.clipboard?.writeText(id);
                setFeedback('已复制');
              }}
              style={{
                flexShrink: 0,
                padding: 4,
                border: 'none',
                background: 'transparent',
                color: 'var(--kb-ink-3)',
                cursor: 'pointer',
                lineHeight: 1,
              }}
            >
              <Copy size={14} aria-hidden="true" />
            </button>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={!detail}
            onClick={() => setShowInfographic((v) => !v)}
            style={{ fontSize: 12, padding: '6px 10px', borderRadius: 6, border: '1px solid var(--kb-accent)', background: 'var(--kb-accent-soft)', color: 'var(--kb-accent)', cursor: 'pointer', fontWeight: 600 }}
          >
            {showInfographic ? '收起信息图面板' : '生成信息图'}
          </button>
          <ViewMetaBar meta={meta} compact quiet />
        </div>
      </div>

      {showInfographic && detail && storyCtx && id && (
        <KbStorylineInfographicPanel
          ctx={storyCtx}
          lineKey={id}
          label={detail.label}
          members={infographicMembers}
          onClose={() => setShowInfographic(false)}
        />
      )}

      {feedback && (
        <div role="status" style={{ marginBottom: 12, padding: '8px 12px', borderRadius: 6, background: 'var(--kb-sage-soft, #ecfdf5)', color: 'var(--kb-sage, #047857)', fontSize: 13 }}>
          {feedback}
        </div>
      )}
      {error && !detail && (
        <WorkspaceAccessNotice
          kind="storyline"
          resourceId={id}
          resourceLabel="故事线"
          httpStatus={errorStatus}
          fallbackError={error}
          backTo={back?.to ?? `${basePath}/storylines${scopeId ? '?scopeId=' + encodeURIComponent(scopeId) : ''}`}
          backLabel={back?.label ?? '故事线列表'}
          onRetry={load}
        />
      )}
      {error && detail && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', fontSize: 13, marginBottom: 12 }}>加载失败：{error}</div>}
      {loading && !detail && <ContentSkeleton variant="detail" label="正在读取故事线详情…" showBar />}

      {detail && (
        <div className="mf-fade-in">
          <StorylineDetailView
          detail={detail}
          richDetail={richDetail}
          activeTab={activeTab}
          onSelectTab={(tab) => {
            const next = new URLSearchParams(params);
            next.set('tab', tab);
            setParams(next, { replace: false });
          }}
          goal={goal}
          causalityEdges={causalityEdges}
          consensusItems={consensusItems}
          onSaveGoal={handleSaveGoal}
          savingGoal={savingGoal}
          onOpenNode={(kind, nodeId) => navigate(withKnowledgeReturn(`${basePath}/nodes/${encodeURIComponent(nodeId)}?kind=${encodeURIComponent(kind)}${scopeId ? '&scopeId=' + encodeURIComponent(scopeId) : ''}`, location.pathname + location.search))}
          onOpenStoryline={(lineKey) => navigate(`${basePath}/storylines/${encodeURIComponent(lineKey)}${scopeId ? "?scopeId=" + encodeURIComponent(scopeId) : ""}`)}
          summarySlot={storyCtx && id ? <KbStorylineSummaryCard ctx={storyCtx} lineKey={id} basePath={basePath} /> : null}
          memberAdderSlot={
            storyCtx && id && (richDetail?.editable ?? true) ? (
              <KbStorylineMemberAdder ctx={storyCtx} lineKey={id} onChanged={load} />
            ) : null
          }
          onRemoveMember={storyCtx && (richDetail?.editable ?? true) ? handleRemoveMember : undefined}
          removingMemberKey={removingKey}
          onNameStages={storyCtx && (richDetail?.causality?.steps?.length ?? 0) > 0 ? () => void handleNameStages() : undefined}
          stagesBusy={stagesBusy}
          stagesNote={stagesNote}
          modelStages={modelStages}
        />
        </div>
      )}
    </div>
  );
}
