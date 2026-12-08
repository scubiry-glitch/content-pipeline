// webapp/src/apps/knowledge/KnowledgeOpsPages.tsx
// A3.6 五类知识运营与详情页：文档节点、节点详情、路由/概念管理、入库进度、运行状况
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useKnowledgeShell } from './KnowledgeShell';
import { useWorkspaceContext } from '../../shared';
import { ViewMetaBar } from '../../shared/ViewMetaBar';
import type { ViewMeta } from '../../shared/viewMeta';
import { knowledgeApi, type QcDay } from './knowledgeApi';
import { KnowledgeNavBar } from './KnowledgeNavBar';
import {
  DocumentsTableView,
  IngestProgressView,
  NodeDetailView,
  RoutesRegistryView,
  RunsStatusView,
  type DailyIngestRow,
  type IngestFailureRow,
  type IngestPinRow,
  type IngestProgressData,
  type KnowledgeNodeItem,
  type RegistryEntryItem,
} from './KnowledgeOpsViews';
import type { KnowledgeSourceKind } from './pivotModel';

const pageStyle = { padding: '24px 16px', maxWidth: 1320, margin: '0 auto' } as const;

/* ---------- 1. 文档节点页 (/knowledge/documents) ---------- */
export function DocumentsPage() {
  const { basePath } = useKnowledgeShell();
  const { workspaceId } = useWorkspaceContext();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [onlyPinned, setOnlyPinned] = useState(false);
  const [items, setItems] = useState<KnowledgeNodeItem[]>([]);
  const [total, setTotal] = useState(0);
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    knowledgeApi
      .listNodes({ source: 'document', q: q.trim() || undefined, limit: 100 })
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
  }, [workspaceId, q]);

  useEffect(() => load(), [load]);

  const visible = onlyPinned ? items.filter((i) => i.pinned) : items;

  const handleTogglePin = async (id: string, nextPinned: boolean) => {
    try {
      await knowledgeApi.setDocumentPin(id, nextPinned);
      setItems((prev) => prev.map((it) => (it.id === id ? { ...it, pinned: nextPinned } : it)));
    } catch (e: any) {
      setError(String(e?.message ?? e));
    }
  };

  return (
    <div style={pageStyle}>
      <KnowledgeNavBar />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <div>
          <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>文档节点</h1>
          <p style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, margin: 0 }}>检索工作区已入库文档节点，支持关键标记（Pin）与下钻节点详情。</p>
        </div>
        <ViewMetaBar meta={meta} sourceRefs={['/api/v1/knowledge/nodes?source=document']} compact />
      </div>

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <input
          type="search"
          aria-label="搜索文档节点"
          placeholder="搜索文档标题…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', width: 240, fontSize: 13 }}
        />
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 13, cursor: 'pointer' }}>
          <input type="checkbox" checked={onlyPinned} onChange={(e) => setOnlyPinned(e.target.checked)} />
          <span>仅看关键文档</span>
        </label>
        <span style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginLeft: 'auto' }}>共 {total} 份文档节点</span>
      </div>

      {error && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', fontSize: 13, marginBottom: 10 }}>加载失败：{error}</div>}
      {loading && items.length === 0 && <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>加载中…</div>}
      {!loading && (
        <DocumentsTableView
          items={visible}
          onTogglePin={handleTogglePin}
          onOpenNode={(id) => navigate(`${basePath}/nodes/${encodeURIComponent(id)}?kind=document`)}
        />
      )}
    </div>
  );
}

/* ---------- 2. 节点详情页 (/knowledge/nodes/:id?kind=...) ---------- */
export function NodeDetailPage() {
  const { basePath } = useKnowledgeShell();
  const { id } = useParams<{ id: string }>();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { workspaceId } = useWorkspaceContext();
  const rawKind = params.get('kind');
  const kind: KnowledgeSourceKind =
    rawKind === 'meeting_question' || rawKind === 'discussion' ? rawKind : 'document';

  const [node, setNode] = useState<KnowledgeNodeItem | null>(null);
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    knowledgeApi
      .getNodeDetail(id, kind)
      .then((res) => {
        if (cancelled) return;
        setNode(res.data);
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
  }, [workspaceId, id, kind]);

  const handleTogglePin = async (nextPinned: boolean) => {
    if (!node) return;
    try {
      await knowledgeApi.setDocumentPin(node.id, nextPinned);
      setNode({ ...node, pinned: nextPinned });
    } catch (e: any) {
      setError(String(e?.message ?? e));
    }
  };

  return (
    <div style={pageStyle}>
      <KnowledgeNavBar />
      <div style={{ marginBottom: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <Link to={`${basePath}/documents`} style={{ fontSize: 13, color: 'var(--kb-ink-2, #4b5563)', textDecoration: 'none' }}>
          ← 返回文档节点
        </Link>
        <ViewMetaBar meta={meta} sourceRefs={['/api/v1/knowledge/nodes/:id']} compact />
      </div>

      {error && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', fontSize: 13, marginBottom: 10 }}>加载失败：{error}</div>}
      {loading && !node && <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>加载中…</div>}
      {node && (
        <NodeDetailView
          node={node}
          onTogglePin={node.kind === 'document' ? handleTogglePin : undefined}
          onOpenStoryline={(lineKey) => navigate(`${basePath}/storylines/${encodeURIComponent(lineKey)}`)}
        />
      )}
    </div>
  );
}

/* ---------- 3. 路由 / 概念管理页 (/knowledge/routes) ---------- */
export function RoutesRegistryPage() {
  const { workspaceId } = useWorkspaceContext();
  const [kindFilter, setKindFilter] = useState<'' | 'axis' | 'topic' | 'entity'>('');
  const [q, setQ] = useState('');
  const [newKind, setNewKind] = useState<'topic' | 'entity' | 'axis'>('topic');
  const [newAxis, setNewAxis] = useState<'knowledge' | 'projects' | 'people'>('knowledge');
  const [newName, setNewName] = useState('');
  const [entries, setEntries] = useState<RegistryEntryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    knowledgeApi
      .listRegistryEntries({ kind: kindFilter || undefined, q: q.trim() || undefined })
      .then((rows) => {
        if (!cancelled) setEntries(rows);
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
  }, [workspaceId, kindFilter, q]);

  useEffect(() => load(), [load]);

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    setFeedback(null);
    try {
      await knowledgeApi.createRegistryEntry({
        kind: newKind,
        name: trimmed,
        ...(newKind === 'axis' ? { axis: newAxis } : {}),
        state: 'confirmed',
      });
      setNewName('');
      setFeedback(`已写入内核注册表：${trimmed}`);
      load();
    } catch (e: any) {
      setFeedback(`写入失败：${e?.message ?? String(e)}`);
    }
  };

  const handleDecide = async (id: string, state: 'confirmed' | 'rejected') => {
    try {
      await knowledgeApi.decideRegistryEntry(id, state);
      setFeedback(state === 'confirmed' ? '候选已确认。' : '候选已驳回。');
      load();
    } catch (e: any) {
      setFeedback(`复核失败：${e?.message ?? String(e)}`);
    }
  };

  const handleAddAlias = async (id: string, alias: string) => {
    try {
      await knowledgeApi.addRegistryAlias(id, alias);
      setFeedback(`已追加别名「${alias}」。`);
      load();
    } catch (e: any) {
      setFeedback(`追加别名失败：${e?.message ?? String(e)}`);
    }
  };

  return (
    <div style={pageStyle}>
      <KnowledgeNavBar />
      <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>概念与路由管理</h1>
      <p style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, margin: '0 0 14px' }}>
        管理当前工作区的三轴概念、议题概念与主体条目；复核候选、追加私有别名均经内核注册表公开接口写入。
      </p>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14, padding: 12, background: 'var(--kb-surface-2, #f9fafb)', borderRadius: 8, border: '1px solid var(--kb-line, #e5e7eb)' }}>
        <select value={newKind} onChange={(e) => setNewKind(e.target.value as any)} style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', fontSize: 13 }}>
          <option value="topic">新增议题概念 (topic)</option>
          <option value="entity">新增主体 (entity)</option>
          <option value="axis">新增三轴节点 (axis)</option>
        </select>
        {newKind === 'axis' && (
          <select value={newAxis} onChange={(e) => setNewAxis(e.target.value as any)} style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', fontSize: 13 }}>
            <option value="knowledge">知识轴</option>
            <option value="projects">项目轴</option>
            <option value="people">人物轴</option>
          </select>
        )}
        <input
          type="text"
          placeholder="输入规范名…"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', width: 220, fontSize: 13 }}
        />
        <button type="button" onClick={handleCreate} style={{ padding: '6px 14px', borderRadius: 6, border: 'none', background: 'var(--kb-accent, #2563eb)', color: 'var(--kb-on-accent, #fff)', fontWeight: 600, cursor: 'pointer', fontSize: 13 }}>
          新增并确认
        </button>

        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
          <select aria-label="按类型筛选" value={kindFilter} onChange={(e) => setKindFilter(e.target.value as any)} style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', fontSize: 13 }}>
            <option value="">全部类型</option>
            <option value="topic">议题</option>
            <option value="entity">主体</option>
            <option value="axis">三轴节点</option>
          </select>
          <input
            type="search"
            placeholder="搜索规范名…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', width: 160, fontSize: 13 }}
          />
        </div>
      </div>

      {feedback && <div role="status" style={{ marginBottom: 10, padding: '8px 12px', borderRadius: 6, background: 'var(--kb-sage-soft, #ecfdf5)', color: 'var(--kb-sage, #047857)', fontSize: 13 }}>{feedback}</div>}
      {error && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', fontSize: 13, marginBottom: 10 }}>加载失败：{error}</div>}
      {loading && entries.length === 0 && <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>加载中…</div>}
      {!loading && <RoutesRegistryView entries={entries} onDecide={handleDecide} onAddAlias={handleAddAlias} />}
    </div>
  );
}

/* ---------- 4. 入库进度页 (/knowledge/ingest) ---------- */
export function IngestProgressPage() {
  const { workspaceId } = useWorkspaceContext();
  const { insideShell } = useKnowledgeShell();
  const [progress, setProgress] = useState<IngestProgressData | null>(null);
  const [daily, setDaily] = useState<DailyIngestRow[]>([]);
  const [pins, setPins] = useState<IngestPinRow[]>([]);
  const [failures, setFailures] = useState<IngestFailureRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([
      knowledgeApi.getIngestProgress(),
      knowledgeApi.getIngestDaily(30),
      knowledgeApi.getIngestPins(50, 0),
      knowledgeApi.getIngestFailures(50, 0),
    ])
      .then(([p, d, pn, f]) => {
        if (cancelled) return;
        setProgress(p);
        setDaily(d);
        setPins(pn);
        setFailures(f);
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
  }, [workspaceId]);

  return (
    <div style={pageStyle}>
      <KnowledgeNavBar />
      <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>知识入库进度</h1>
      <p style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, margin: '0 0 14px' }}>
        实测展示会议、文档、群讨论三类来源的工作区入库计数、近 30 天趋势、关键文档与失败清单。
      </p>

      {error && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', fontSize: 13, marginBottom: 10 }}>加载失败：{error}</div>}
      {loading && !progress && <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>加载中…</div>}
      {progress && (
        <IngestProgressView
          progress={progress}
          daily={daily}
          pins={pins}
          failures={failures}
          variant={insideShell ? 'studio' : 'classic'}
        />
      )}
    </div>
  );
}

/* ---------- 5. 运行状况页 (/knowledge/runs) ---------- */
export function RunsStatusPage() {
  const { workspaceId } = useWorkspaceContext();
  const [latestQc, setLatestQc] = useState<QcDay | null>(null);
  const [failureCount, setFailureCount] = useState(0);
  const [resplitCount, setResplitCount] = useState(0);
  const [reviewCount, setReviewCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [runningQc, setRunningQc] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([
      knowledgeApi.getQcDaily(14),
      knowledgeApi.getIngestFailures(100, 0),
      knowledgeApi.getPendingResplits(),
      knowledgeApi.getGraph(),
    ])
      .then(([qc, fails, resplits, graph]) => {
        if (cancelled) return;
        setLatestQc(qc.days[0] ?? null);
        setFailureCount(fails.length);
        setResplitCount(Array.isArray(resplits) ? resplits.length : 0);
        setReviewCount(graph.data.reviewCount ?? 0);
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
  }, [workspaceId]);

  useEffect(() => load(), [load]);

  const handleRunQc = async () => {
    setRunningQc(true);
    try {
      const day = await knowledgeApi.runQc();
      setLatestQc(day);
    } catch (e: any) {
      setError(String(e?.message ?? e));
    } finally {
      setRunningQc(false);
    }
  };

  return (
    <div style={pageStyle}>
      <KnowledgeNavBar />
      <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>知识流水线运行状况</h1>
      <p style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, margin: '0 0 14px' }}>
        汇总每日质检体检、入库死信、自愈重拆队列与待人工复核积压。
      </p>
      {error && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', fontSize: 13, marginBottom: 10 }}>加载失败：{error}</div>}
      {loading && !latestQc && <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>加载中…</div>}
      <RunsStatusView
        latestQc={latestQc}
        failureCount={failureCount}
        resplitCount={resplitCount}
        reviewCount={reviewCount}
        onTriggerQc={handleRunQc}
        runningQc={runningQc}
      />
    </div>
  );
}
