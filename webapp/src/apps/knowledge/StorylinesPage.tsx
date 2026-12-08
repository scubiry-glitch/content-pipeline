// webapp/src/apps/knowledge/StorylinesPage.tsx
// App 2 · 故事线列表（专题 / 时间流）与故事线详情（8 个视图 + 目标确认）（ADR-006 A3.4）
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useWorkspaceContext } from '../../shared';
import { ViewMetaBar } from '../../shared/ViewMetaBar';
import type { ViewMeta } from '../../shared/viewMeta';
import { DIAGNOSTIC_BY_KEY, type GraphLineSummary } from './graphModel';
import { knowledgeApi } from './knowledgeApi';
import { KnowledgeNavBar } from './KnowledgeNavBar';
import { formatPivotCellLabel, type KnowledgeSourceKind } from './pivotModel';
import { StorylineDetailView } from './StorylineDetailView';
import {
  sortStorylines,
  type StorylineCausalEdge,
  type StorylineConsensusItem,
  type StorylineDetailData,
  type StorylineDetailTabKey,
  type StorylineGoalView,
  type StorylineListMode,
} from './storylinesModel';

export function StorylinesPage() {
  const { workspaceId } = useWorkspaceContext();
  const [params, setParams] = useSearchParams();
  const mode: StorylineListMode = params.get('view') === 'stream' ? 'stream' : 'topic';
  const sourceParam = params.get('source');
  const source: '' | KnowledgeSourceKind =
    sourceParam === 'document' || sourceParam === 'meeting_question' || sourceParam === 'discussion'
      ? sourceParam
      : '';
  const [q, setQ] = useState(params.get('q') ?? '');

  const [items, setItems] = useState<GraphLineSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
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
    return () => {
      cancelled = true;
    };
  }, [workspaceId, q, source]);

  const ordered = useMemo(() => sortStorylines(items, mode), [items, mode]);

  const updateParam = (key: string, val: string | null) => {
    const next = new URLSearchParams(params);
    if (!val) next.delete(key);
    else next.set(key, val);
    setParams(next, { replace: false });
  };

  return (
    <div style={{ padding: '24px 16px', maxWidth: 1280, margin: '0 auto' }}>
      <KnowledgeNavBar />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <div>
          <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>故事线列表</h1>
          <p style={{ color: '#6b7280', fontSize: 13, margin: 0 }}>
            支持「专题视图」与「时间流视图」双模式切换，点击进入 8 视图故事线详情页。
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <ViewMetaBar meta={meta} sourceRefs={['/api/v1/knowledge/storylines']} compact />
          <Link to="/knowledge/graph" style={{ fontSize: 13, color: '#1d4ed8', textDecoration: 'none' }}>
            图谱树 →
          </Link>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 14 }}>
        <div style={{ display: 'inline-flex', border: '1px solid #d1d5db', borderRadius: 6, overflow: 'hidden' }}>
          <button
            type="button"
            onClick={() => updateParam('view', null)}
            style={{
              padding: '6px 12px',
              border: 'none',
              cursor: 'pointer',
              fontSize: 13,
              background: mode === 'topic' ? '#2563eb' : '#fff',
              color: mode === 'topic' ? '#fff' : '#374151',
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
              borderLeft: '1px solid #d1d5db',
              cursor: 'pointer',
              fontSize: 13,
              background: mode === 'stream' ? '#2563eb' : '#fff',
              color: mode === 'stream' ? '#fff' : '#374151',
              fontWeight: mode === 'stream' ? 600 : 400,
            }}
          >
            时间流视图
          </button>
        </div>

        <input
          type="search"
          aria-label="搜索故事线"
          placeholder="按故事线标题筛选…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid #d1d5db', width: 240, fontSize: 13 }}
        />

        <select
          aria-label="来源类型筛选"
          value={source}
          onChange={(e) => updateParam('source', e.target.value || null)}
          style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid #d1d5db', fontSize: 13, background: '#fff' }}
        >
          <option value="">全部来源</option>
          <option value="document">文档</option>
          <option value="meeting_question">会议问题</option>
          <option value="discussion">群讨论</option>
        </select>

        <span style={{ fontSize: 12, color: '#6b7280', marginLeft: 'auto' }}>共 {total} 条故事线</span>
      </div>

      {error && <div role="alert" style={{ color: '#b91c1c', fontSize: 13, marginBottom: 12 }}>加载失败：{error}</div>}
      {loading && items.length === 0 && <div style={{ color: '#6b7280', fontSize: 13 }}>加载中…</div>}
      {!loading && !error && ordered.length === 0 && (
        <div style={{ color: '#6b7280', fontSize: 13, border: '1px dashed #d1d5db', borderRadius: 8, padding: 20, textAlign: 'center' }}>
          当前工作区暂无匹配的故事线。
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: mode === 'topic' ? 'repeat(auto-fill, minmax(340px, 1fr))' : '1fr', gap: 12 }}>
        {ordered.map((line) => (
          <Link
            key={line.key}
            to={`/knowledge/storylines/${encodeURIComponent(line.key)}`}
            style={{
              display: 'block',
              textDecoration: 'none',
              color: 'inherit',
              border: '1px solid #e5e7eb',
              borderRadius: 10,
              padding: 14,
              background: '#fff',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
              <strong style={{ fontSize: 15, color: '#111827' }}>{line.label}</strong>
              <span style={{ fontSize: 12, color: '#1d4ed8', fontWeight: 600, whiteSpace: 'nowrap' }}>
                {line.signal.score5.toFixed(1)} 分
              </span>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
              {line.flags.map((f) => (
                <span key={f} style={{ fontSize: 11, padding: '1px 7px', borderRadius: 999, background: '#f3f4f6', color: '#374151' }}>
                  {DIAGNOSTIC_BY_KEY[f]?.label ?? f}
                </span>
              ))}
              <span style={{ fontSize: 11, padding: '1px 7px', borderRadius: 999, background: '#eff6ff', color: '#1d4ed8' }}>
                {formatPivotCellLabel('signalTier', line.signal.tier)}
              </span>
            </div>
            <div style={{ fontSize: 12, color: '#6b7280', marginTop: 8 }}>
              {line.memberCount} 份证据（高信号 {line.signal.high}） · {line.content.qualified ? '内容达标' : '待补厚'}
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

export function StorylineDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { workspaceId } = useWorkspaceContext();
  const [params, setParams] = useSearchParams();
  const activeTab = (params.get('tab') as StorylineDetailTabKey) || 'overview';

  const [detail, setDetail] = useState<StorylineDetailData | null>(null);
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [goal, setGoal] = useState<StorylineGoalView | null>(null);
  const [causalityEdges, setCausalityEdges] = useState<StorylineCausalEdge[]>([]);
  const [consensusItems, setConsensusItems] = useState<StorylineConsensusItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [savingGoal, setSavingGoal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!id) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    knowledgeApi
      .getStorylineDetail(id)
      .then((res) => {
        if (cancelled) return;
        setDetail(res.data);
        setMeta(res.meta);
        // 并发读取目标、因果与共识（局部失败降级为空列表）
        knowledgeApi.getStorylineGoal(id).then((g) => { if (!cancelled) setGoal(g.goal); }).catch(() => {});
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
        if (!cancelled) setError(String(e?.message ?? e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, id]);

  useEffect(() => load(), [load]);

  const handleSaveGoal = async (goalText: string, confirmed: boolean) => {
    if (!id) return;
    setSavingGoal(true);
    setFeedback(null);
    try {
      const res = await knowledgeApi.saveStorylineGoal(id, goalText, confirmed);
      setGoal(res.record);
      setFeedback('目标已确认保存，后续自动重跑不会覆盖。');
    } catch (e: any) {
      setFeedback(`保存目标失败：${e?.message ?? String(e)}`);
    } finally {
      setSavingGoal(false);
    }
  };

  return (
    <div style={{ padding: '24px 16px', maxWidth: 1200, margin: '0 auto' }}>
      <div style={{ marginBottom: 10 }}>
        <Link to="/knowledge/storylines" style={{ fontSize: 13, color: '#4b5563', textDecoration: 'none' }}>
          ← 返回故事线列表
        </Link>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <div>
          <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>{detail?.label ?? id}</h1>
          <p style={{ color: '#6b7280', fontSize: 12, margin: 0 }}>故事线标识：{id}</p>
        </div>
        <ViewMetaBar meta={meta} sourceRefs={['/api/v1/knowledge/storylines/:id']} compact />
      </div>

      {feedback && (
        <div role="status" style={{ marginBottom: 12, padding: '8px 12px', borderRadius: 6, background: '#ecfdf5', color: '#047857', fontSize: 13 }}>
          {feedback}
        </div>
      )}
      {error && <div role="alert" style={{ color: '#b91c1c', fontSize: 13, marginBottom: 12 }}>加载失败：{error}</div>}
      {loading && !detail && <div style={{ color: '#6b7280', fontSize: 13 }}>加载中…</div>}

      {detail && (
        <StorylineDetailView
          detail={detail}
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
          onOpenNode={(kind, nodeId) => navigate(`/knowledge/nodes/${encodeURIComponent(nodeId)}?kind=${encodeURIComponent(kind)}`)}
        />
      )}
    </div>
  );
}
