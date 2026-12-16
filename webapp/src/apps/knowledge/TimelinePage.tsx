import { withKnowledgeReturn } from '../../shared/knowledgeReturn';
import { useLocation } from 'react-router-dom';
// webapp/src/apps/knowledge/TimelinePage.tsx
// App 2 · 知识时间轴（泳道 × 真实时间 × 因果箭头 + 因果时间链 + 讨论时间链 + 自动规则）（ADR-006 A3.5）
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useKnowledgeShell } from './KnowledgeShell';
import { useWorkspaceContext } from '../../shared';
import { ContentSkeleton } from '../../shared/LoadingFrame';
import { useViewCache } from '../../shared/viewCache';
import { ViewMetaBar } from '../../shared/ViewMetaBar';
import type { ViewMeta } from '../../shared/viewMeta';
import { KbDiscussionChainsPanel, KbTimelineRulesPanel } from './KbTimelineExtensions';
import { knowledgeApi } from './knowledgeApi';
import { KnowledgeNavBar } from './KnowledgeNavBar';
import type { KnowledgeSourceKind } from './pivotModel';
import { isSourceKind } from './sourceKinds';
import type { StoryContext } from './storiesApi';
import { TimelineCanvasView } from './TimelineCanvasView';
import { buildTimelineLayout, extractTimeChains, type KnowledgeTimelineData } from './timelineModel';

type TimelineMode = 'axis' | 'chains' | 'discussion-chains' | 'rules';

export function TimelinePage() {
  const { basePath } = useKnowledgeShell();
  const { workspaceId } = useWorkspaceContext();
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const rawMode = params.get('mode');
  const mode: TimelineMode =
    rawMode === 'chains' || rawMode === 'discussion-chains' || rawMode === 'rules' ? rawMode : 'axis';
  const sourceParam = params.get('source');
  const source: '' | KnowledgeSourceKind =
    isSourceKind(sourceParam) ? sourceParam : '';
  const scopeId = params.get('scopeId') || undefined;
  const selectedChainId = params.get('chain');
  const selectedRuleId = params.get('rule') ?? '';
  const query = params.get('q') ?? '';
  const setQuery = (value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set('q', value);
    else next.delete('q');
    setParams(next, { replace: true });
  };

  const storyCtx: StoryContext = useMemo(() => ({ workspaceId, scopeId }), [workspaceId, scopeId]);
  const viewCache = useViewCache();
  const cacheKey = `kb:timeline:${source}:${scopeId ?? ''}`;
  const initialHit = viewCache?.get<{ data: KnowledgeTimelineData; meta: ViewMeta | null }>(cacheKey)?.data;

  const [data, setData] = useState<KnowledgeTimelineData | null>(() => initialHit?.data ?? null);
  const [meta, setMeta] = useState<ViewMeta | null>(() => initialHit?.meta ?? null);
  const [loading, setLoading] = useState(() => !initialHit);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const hit = viewCache?.get<{ data: KnowledgeTimelineData; meta: ViewMeta | null }>(cacheKey)?.data;
    if (hit) {
      setData(hit.data);
      setMeta(hit.meta);
      setLoading(false);
    } else {
      setData(null);
      setLoading(true);
    }
    setError(null);
    knowledgeApi
      .getTimeline({ source: source || undefined, scopeId })
      .then((res) => {
        if (cancelled) return;
        viewCache?.set(cacheKey, { data: res.data, meta: res.meta });
        setData(res.data);
        setMeta(res.meta);
      })
      .catch((e) => {
        if (!cancelled && !hit) setError(String(e?.message ?? e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, source, scopeId, viewCache, cacheKey]);

  const layout = useMemo(() => (data ? buildTimelineLayout(data, { query, source }) : null), [data, query, source]);
  const chains = useMemo(() => (data ? extractTimeChains(data) : []), [data]);

  const updateParams = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (!v) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: false });
  };

  const tabBtn = (target: TimelineMode, label: string, first = false) => {
    const active = mode === target;
    return (
      <button
        key={target}
        type="button"
        onClick={() => updateParams({ mode: target === 'axis' ? null : target })}
        style={{
          padding: '6px 12px',
          border: 'none',
          borderLeft: first ? 'none' : '1px solid var(--kb-line, #d1d5db)',
          cursor: 'pointer',
          fontSize: 13,
          background: active ? 'var(--kb-accent, #2563eb)' : 'var(--kb-surface, #fff)',
          color: active ? 'var(--kb-on-accent, #fff)' : 'var(--kb-ink-2, #374151)',
          fontWeight: active ? 600 : 400,
          whiteSpace: 'nowrap',
        }}
      >
        {label}
      </button>
    );
  };

  return (
    <div style={{ padding: '24px 16px', maxWidth: 1360, margin: '0 auto' }}>
      <KnowledgeNavBar />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <div>
          <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>知识时间轴与时间链</h1>
          <p style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, margin: 0 }}>
            泳道 × 真实时间 × 线内因果箭头；支持讨论时间链追踪与关键词自动聚合规则。
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {(mode === 'axis' || mode === 'chains') && (
            <ViewMetaBar meta={meta} sourceRefs={['/api/v1/knowledge/timeline']} compact />
          )}
          <Link to={`${basePath}/storylines`} style={{ fontSize: 13, color: 'var(--kb-accent, #1d4ed8)', textDecoration: 'none' }}>
            故事线列表 →
          </Link>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 14 }}>
        <div style={{ display: 'inline-flex', border: '1px solid var(--kb-line, #d1d5db)', borderRadius: 6, overflow: 'hidden', flexWrap: 'wrap' }}>
          {tabBtn('axis', '泳道时间轴', true)}
          {tabBtn('chains', `因果时间链（${chains.length}）`)}
          {tabBtn('discussion-chains', '讨论时间链')}
          {tabBtn('rules', '自动规则')}
        </div>

        {(mode === 'axis' || mode === 'chains') && (
          <>
            <input
              type="search"
              aria-label="筛选泳道或事件"
              placeholder="筛选泳道或事件标题…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', width: 220, fontSize: 13 }}
            />

            <select
              aria-label="来源过滤"
              value={source}
              onChange={(e) => updateParams({ source: e.target.value || null })}
              style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', fontSize: 13, background: 'var(--kb-surface, #fff)' }}
            >
              <option value="">全部来源</option>
              <option value="document">文档</option>
              <option value="meeting_question">会议问题</option>
              <option value="meeting_signal">会议信号</option>
              <option value="discussion">群讨论</option>
            </select>

            {layout && (
              <span style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginLeft: 'auto' }}>
                {layout.lanes.length} 条泳道 · {layout.totalEvents} 个有日期事件 · {layout.totalArrows} 条因果箭头
              </span>
            )}
          </>
        )}
      </div>

      {(mode === 'axis' || mode === 'chains') && (
        <>
          {error && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', fontSize: 13, marginBottom: 12 }}>加载失败：{error}</div>}
          {loading && !data && <ContentSkeleton variant="list" rows={5} label="正在加载时间轴…" showBar />}

          {data && layout && (
            <div className="mf-fade-in">
              <TimelineCanvasView
                layout={layout}
                chains={chains}
                undated={data.undated}
                mode={mode}
                onOpenLane={(lineKey) => navigate(`${basePath}/storylines/${encodeURIComponent(lineKey)}${scopeId ? "?scopeId=" + encodeURIComponent(scopeId) : ""}`)}
                onOpenNode={(kind, id) => navigate(withKnowledgeReturn(`${basePath}/nodes/${encodeURIComponent(id)}?kind=${encodeURIComponent(kind)}${scopeId ? '&scopeId=' + encodeURIComponent(scopeId) : ''}`, location.pathname + location.search))}
              />
            </div>
          )}
        </>
      )}

      {mode === 'discussion-chains' && (
        <KbDiscussionChainsPanel
          ctx={storyCtx}
          selectedChainId={selectedChainId}
          ruleId={selectedRuleId}
          onSelectRule={(r) => updateParams({ rule: r || null, chain: null })}
          onClearSelectedChain={() => updateParams({ chain: null })}
        />
      )}

      {mode === 'rules' && (
        <KbTimelineRulesPanel
          ctx={storyCtx}
          onOpenChain={(chainId) => updateParams({ mode: 'discussion-chains', chain: chainId, rule: null })}
          onOpenRule={(ruleId) => updateParams({ mode: 'discussion-chains', rule: ruleId, chain: null })}
        />
      )}
    </div>
  );
}
