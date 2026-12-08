// webapp/src/apps/knowledge/TimelinePage.tsx
// App 2 · 知识时间轴（泳道 × 真实时间 × 因果箭头 + 时间链）（ADR-006 A3.5）
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useKnowledgeShell } from './KnowledgeShell';
import { useWorkspaceContext } from '../../shared';
import { ViewMetaBar } from '../../shared/ViewMetaBar';
import type { ViewMeta } from '../../shared/viewMeta';
import { knowledgeApi } from './knowledgeApi';
import { KnowledgeNavBar } from './KnowledgeNavBar';
import type { KnowledgeSourceKind } from './pivotModel';
import { TimelineCanvasView } from './TimelineCanvasView';
import { buildTimelineLayout, extractTimeChains, type KnowledgeTimelineData } from './timelineModel';

export function TimelinePage() {
  const { basePath } = useKnowledgeShell();
  const { workspaceId } = useWorkspaceContext();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const mode: 'axis' | 'chains' = params.get('mode') === 'chains' ? 'chains' : 'axis';
  const sourceParam = params.get('source');
  const source: '' | KnowledgeSourceKind =
    sourceParam === 'document' || sourceParam === 'meeting_question' || sourceParam === 'discussion'
      ? sourceParam
      : '';
  const [query, setQuery] = useState(params.get('q') ?? '');

  const [data, setData] = useState<KnowledgeTimelineData | null>(null);
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    knowledgeApi
      .getTimeline({ source: source || undefined })
      .then((res) => {
        if (cancelled) return;
        setData(res.data);
        setMeta(res.meta);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e?.message ?? e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, source]);

  const layout = useMemo(() => (data ? buildTimelineLayout(data, { query, source }) : null), [data, query, source]);
  const chains = useMemo(() => (data ? extractTimeChains(data) : []), [data]);

  const setParam = (k: string, v: string | null) => {
    const next = new URLSearchParams(params);
    if (!v) next.delete(k);
    else next.set(k, v);
    setParams(next, { replace: false });
  };

  return (
    <div style={{ padding: '24px 16px', maxWidth: 1360, margin: '0 auto' }}>
      <KnowledgeNavBar />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <div>
          <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>知识时间轴与时间链</h1>
          <p style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, margin: 0 }}>
            泳道 × 真实时间 × 线内因果箭头；无日期节点单列呈现不造假日期。
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <ViewMetaBar meta={meta} sourceRefs={['/api/v1/knowledge/timeline']} compact />
          <Link to={`${basePath}/storylines`} style={{ fontSize: 13, color: 'var(--kb-accent, #1d4ed8)', textDecoration: 'none' }}>
            故事线列表 →
          </Link>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 14 }}>
        <div style={{ display: 'inline-flex', border: '1px solid var(--kb-line, #d1d5db)', borderRadius: 6, overflow: 'hidden' }}>
          <button
            type="button"
            onClick={() => setParam('mode', null)}
            style={{
              padding: '6px 12px',
              border: 'none',
              cursor: 'pointer',
              fontSize: 13,
              background: mode === 'axis' ? 'var(--kb-accent, #2563eb)' : 'var(--kb-surface, #fff)',
              color: mode === 'axis' ? 'var(--kb-on-accent, #fff)' : 'var(--kb-ink-2, #374151)',
              fontWeight: mode === 'axis' ? 600 : 400,
            }}
          >
            泳道时间轴
          </button>
          <button
            type="button"
            onClick={() => setParam('mode', 'chains')}
            style={{
              padding: '6px 12px',
              border: 'none',
              borderLeft: '1px solid var(--kb-line, #d1d5db)',
              cursor: 'pointer',
              fontSize: 13,
              background: mode === 'chains' ? 'var(--kb-accent, #2563eb)' : 'var(--kb-surface, #fff)',
              color: mode === 'chains' ? 'var(--kb-on-accent, #fff)' : 'var(--kb-ink-2, #374151)',
              fontWeight: mode === 'chains' ? 600 : 400,
            }}
          >
            时间链（{chains.length}）
          </button>
        </div>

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
          onChange={(e) => setParam('source', e.target.value || null)}
          style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', fontSize: 13, background: 'var(--kb-surface, #fff)' }}
        >
          <option value="">全部来源</option>
          <option value="document">文档</option>
          <option value="meeting_question">会议问题</option>
          <option value="discussion">群讨论</option>
        </select>

        {layout && (
          <span style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginLeft: 'auto' }}>
            {layout.lanes.length} 条泳道 · {layout.totalEvents} 个有日期事件 · {layout.totalArrows} 条因果箭头
          </span>
        )}
      </div>

      {error && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', fontSize: 13, marginBottom: 12 }}>加载失败：{error}</div>}
      {loading && !data && <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>加载中…</div>}

      {data && layout && (
        <TimelineCanvasView
          layout={layout}
          chains={chains}
          undated={data.undated}
          mode={mode}
          onOpenLane={(lineKey) => navigate(`${basePath}/storylines/${encodeURIComponent(lineKey)}`)}
          onOpenNode={(kind, id) => navigate(`${basePath}/nodes/${encodeURIComponent(id)}?kind=${encodeURIComponent(kind)}`)}
        />
      )}
    </div>
  );
}
