// webapp/src/apps/knowledge/KnowledgeOpsPages.tsx
// A3.6 五类知识运营与详情页：文档节点、节点详情、路由/概念管理、入库进度、运行状况
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useKnowledgeShell } from './KnowledgeShell';
import { useWorkspaceContext } from '../../shared';
import { ViewMetaBar } from '../../shared/ViewMetaBar';
import type { ViewMeta } from '../../shared/viewMeta';
import {
  KbConceptMountsPanel,
  KbConfirmedRoutingRulesPanel,
  useConceptCatalog,
} from './KbConceptMountsSection';
import { KbDiscussionDeepDive, KbNodeEvidenceSection } from './KbNodeEvidencePanel';
import { KbPipelineRunsSection } from './KbPipelineRunsSection';
import { ArchiveChainSection } from './ArchiveChainSection';
import { useAuth } from '../../contexts/AuthContext';
import { knowledgeApi, knowledgeRequest, type QcDay } from './knowledgeApi';
import { DocumentOwnershipReview } from './DocumentOwnershipReview';
import { dateRangeParams } from './documentsDateRange';
import { KnowledgeNavBar } from './KnowledgeNavBar';
import { boardUrl, pageSize, tierLabel, type BoardContext } from './OperationsControls';
import { storiesApi } from './storiesApi';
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
import { isSourceKind } from './sourceKinds';

const pageStyle = { padding: '24px 16px', maxWidth: 1320, margin: '0 auto' } as const;

interface DocumentsBoardResponse {
  data: {
    items: Array<
      Omit<KnowledgeNodeItem, 'parties' | 'groupId' | 'confidentiality'> & {
        parties?: string[];
        groupId?: string | null;
        confidentiality?: string | null;
      }
    >;
    total: number;
    lines: { key: string; label: string }[];
    editable: boolean;
  };
  meta?: ViewMeta;
}

/* ---------- 1. 文档节点页 (/knowledge/documents & /kb/documents) ---------- */
export function DocumentsPage() {
  const { basePath } = useKnowledgeShell();
  const { workspaceId } = useWorkspaceContext();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const scopeId = params.get('scopeId') || undefined;
  const boardCtx: BoardContext = useMemo(() => ({ workspaceId, scopeId }), [workspaceId, scopeId]);

  const [q, setQ] = useState('');
  const [tier, setTier] = useState('');
  const [membership, setMembership] = useState('');
  const [pinned, setPinned] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [groupBy, setGroupBy] = useState<'none' | 'tier' | 'line' | 'subject'>('none');
  const [offset, setOffset] = useState(0);

  const [items, setItems] = useState<KnowledgeNodeItem[]>([]);
  const [lines, setLines] = useState<{ key: string; label: string }[]>([]);
  const [editable, setEditable] = useState(false);
  const [total, setTotal] = useState(0);
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkLine, setBulkLine] = useState('');
  const [bulkLines, setBulkLines] = useState<{ key: string; label: string }[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [reviewRevision, setReviewRevision] = useState(0);

  const load = useCallback(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    knowledgeRequest<DocumentsBoardResponse>(
      boardUrl('documents', boardCtx, {
        q: q.trim(),
        tier,
        membership,
        pinned,
        ...dateRangeParams(fromDate, toDate),
        limit: pageSize,
        offset,
      }),
      'GET',
      controller.signal,
    )
      .then((res) => {
        if (controller.signal.aborted) return;
        const normalized: KnowledgeNodeItem[] = (res.data?.items ?? []).map((it) => ({
          ...it,
          parties: it.parties ?? [],
          groupId: it.groupId ?? null,
          confidentiality: it.confidentiality ?? null,
        }));
        setItems(normalized);
        setTotal(res.data?.total ?? normalized.length);
        setLines(res.data?.lines ?? []);
        setEditable(Boolean(res.data?.editable));
        setMeta(res.meta ?? null);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(String(e?.message ?? e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [boardCtx, q, tier, membership, pinned, fromDate, toDate, offset]);

  useEffect(() => load(), [load, reviewRevision]);

  const lineLabels = useMemo(() => new Map(lines.map((l) => [l.key, l.label])), [lines]);

  const grouped = useMemo(() => {
    if (groupBy === 'none') return null;
    const map = new Map<string, KnowledgeNodeItem[]>();
    for (const item of items) {
      const keys =
        groupBy === 'tier'
          ? [tierLabel(item.signalTier)]
          : groupBy === 'line'
            ? item.lineKeys
            : item.subjects;
      for (const key of new Set(keys.length ? keys : [''])) {
        map.set(key, [...(map.get(key) ?? []), item]);
      }
    }
    return [...map.entries()];
  }, [items, groupBy]);

  const handleTogglePin = async (id: string, nextPinned: boolean) => {
    setFeedback(null);
    try {
      await knowledgeRequest(boardUrl(`documents/${encodeURIComponent(id)}/pin`, boardCtx), 'PATCH', undefined, {
        pinned: nextPinned,
      });
      setItems((prev) => prev.map((it) => (it.id === id ? { ...it, pinned: nextPinned } : it)));
      setFeedback(nextPinned ? '已设为关键文档。' : '已取消关键标记。');
    } catch (e: any) {
      setError(String(e?.message ?? e));
    }
  };

  const refreshOwnership = () => setReviewRevision(n => n + 1);

  const handleRemoveFromStoryline = async (docId: string, lineKey: string) => {
    const kId = `${docId}:${lineKey}`;
    setBusyKey(kId);
    setFeedback(null);
    try {
      await storiesApi.save(boardCtx, lineKey, 'members', { kind: 'document', id: docId, included: false });
      setFeedback(`已从「${lineLabels.get(lineKey) ?? lineKey}」移出文档。`);
      refreshOwnership();
    } catch (e: any) {
      setError(String(e?.message ?? e));
    } finally {
      setBusyKey(null);
    }
  };

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  // 首次勾选时拉一次全量故事线供指派目标下拉
  useEffect(() => {
    if (selected.size !== 1 || bulkLines.length) return;
    const controller = new AbortController();
    const p = new URLSearchParams({ workspaceId, ...(scopeId ? { scopeId } : {}), limit: '200' });
    knowledgeRequest<{ data: { items: { key: string; label: string }[] } }>(
      `/knowledge/storylines?${p}`, 'GET', controller.signal,
    )
      .then((res) => setBulkLines(res.data?.items ?? []))
      .catch(() => undefined);
    return () => controller.abort();
  }, [selected.size, bulkLines.length, workspaceId, scopeId]);

  const handleBulkAssign = async () => {
    if (!bulkLine || !selected.size) return;
    setBulkBusy(true);
    setFeedback(null);
    setError(null);
    const label = bulkLines.find((l) => l.key === bulkLine)?.label ?? bulkLine;
    let ok = 0;
    const failed: string[] = [];
    for (const id of selected) {
      const item = items.find((it) => it.id === id);
      try {
        await storiesApi.save(boardCtx, bulkLine, 'members', { kind: 'document', id, included: true });
        ok++;
      } catch {
        failed.push(item?.title ?? id);
      }
    }
    setBulkBusy(false);
    setSelected(new Set());
    setBulkLine('');
    setFeedback(`已将 ${ok} 篇文档指派到「${label}」${failed.length ? `；${failed.length} 篇失败：${failed.slice(0, 3).join('、')}${failed.length > 3 ? '…' : ''}` : ''}。`);
    refreshOwnership();
  };

  const selectStyle = {
    padding: '6px 8px',
    borderRadius: 6,
    border: '1px solid var(--kb-line, #d1d5db)',
    background: 'var(--kb-surface, #ffffff)',
    color: 'var(--kb-ink, #111827)',
    fontSize: 13,
  } as const;
  const dateLabelStyle = { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--kb-ink-2, #374151)' } as const;

  const hasMore = offset + pageSize < total;

  return (
    <div style={pageStyle}>
      <KnowledgeNavBar />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <div>
          <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>文档节点</h1>
          <p style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, margin: 0 }}>
            检索工作区已入库文档节点，支持信号层级/归属/关键/日期筛选、按维分组、关键标记与故事线快速调整。
          </p>
        </div>
        <ViewMetaBar meta={meta} sourceRefs={['/api/v1/knowledge/documents']} compact />
      </div>

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <input
          type="search"
          aria-label="搜索文档节点"
          placeholder="搜索文档标题…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOffset(0);
          }}
          style={{ ...selectStyle, width: 220 }}
        />
        <select
          aria-label="按信号层级筛选"
          value={tier}
          onChange={(e) => {
            setTier(e.target.value);
            setOffset(0);
          }}
          style={selectStyle}
        >
          <option value="">全部信号</option>
          <option value="high">高信号</option>
          <option value="mid">中信号</option>
          <option value="low">低信号</option>
        </select>
        <select
          aria-label="按故事线归属筛选"
          value={membership}
          onChange={(e) => {
            setMembership(e.target.value);
            setOffset(0);
          }}
          style={selectStyle}
        >
          <option value="">全部归属</option>
          <option value="assigned">已有故事线</option>
          <option value="unassigned">待归属</option>
        </select>
        <select
          aria-label="按关键标记筛选"
          value={pinned}
          onChange={(e) => {
            setPinned(e.target.value);
            setOffset(0);
          }}
          style={selectStyle}
        >
          <option value="">全部标记</option>
          <option value="true">仅关键文档</option>
          <option value="false">仅普通文档</option>
        </select>
        <label style={dateLabelStyle}>
          开始日期
          <input
            type="date"
            aria-label="开始日期"
            value={fromDate}
            max={toDate || undefined}
            onChange={(e) => {
              setFromDate(e.target.value);
              setOffset(0);
            }}
            style={selectStyle}
          />
        </label>
        <label style={dateLabelStyle}>
          结束日期
          <input
            type="date"
            aria-label="结束日期"
            value={toDate}
            min={fromDate || undefined}
            onChange={(e) => {
              setToDate(e.target.value);
              setOffset(0);
            }}
            style={selectStyle}
          />
        </label>
        <select
          aria-label="本页分组方式"
          value={groupBy}
          onChange={(e) => setGroupBy(e.target.value as 'none' | 'tier' | 'line' | 'subject')}
          style={selectStyle}
        >
          <option value="none">不分组（列表）</option>
          <option value="tier">按信号层级分组</option>
          <option value="line">按故事线分组</option>
          <option value="subject">按主体分组</option>
        </select>
        <span style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginLeft: 'auto' }}>
          共 {total} 份可见文档 · 本页 {items.length} 份
        </span>
      </div>

      {(fromDate || toDate) && (
        <p role="status" style={{ margin: '0 0 10px', fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>
          已按文档时间筛选：只显示所选范围内的文档，没有时间的文档不显示。
        </p>
      )}

      {membership === 'unassigned' && workspaceId && (
        <DocumentOwnershipReview key={workspaceId + '/' + (scopeId ?? '')} ctx={boardCtx}
          basePath={basePath} revision={reviewRevision} onApplied={refreshOwnership} />
      )}
      {selected.size > 0 && (
        <div role="group" aria-label="批量指派" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10, padding: '8px 12px', borderRadius: 6, background: 'var(--kb-accent-soft, #eff6ff)', fontSize: 13 }}>
          <span>已选 {selected.size} 篇</span>
          <select
            aria-label="批量指派目标故事线"
            value={bulkLine}
            onChange={(e) => setBulkLine(e.target.value)}
            style={selectStyle}
          >
            <option value="">选择目标故事线…</option>
            {bulkLines.map((l) => (
              <option key={l.key} value={l.key}>{l.label}</option>
            ))}
            {bulkLine && !bulkLines.some((l) => l.key === bulkLine) && (
              <option value={bulkLine}>{bulkLine}</option>
            )}
          </select>
          <button
            type="button"
            aria-label="批量指派提交"
            disabled={!bulkLine || bulkBusy}
            onClick={handleBulkAssign}
            style={{ padding: '6px 14px', borderRadius: 6, border: '1px solid var(--kb-accent, #1d4ed8)', background: 'var(--kb-accent, #1d4ed8)', color: 'var(--kb-surface, #fff)', cursor: bulkLine && !bulkBusy ? 'pointer' : 'not-allowed', fontSize: 13 }}
          >
            {bulkBusy ? '指派中…' : `指派 ${selected.size} 篇`}
          </button>
          <button
            type="button"
            onClick={() => setSelected(new Set())}
            style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', background: 'var(--kb-surface, #fff)', cursor: 'pointer', fontSize: 13 }}
          >
            取消选择
          </button>
        </div>
      )}
      {feedback && (
        <div role="status" style={{ marginBottom: 10, padding: '7px 12px', borderRadius: 6, background: 'var(--kb-sage-soft, #ecfdf5)', color: 'var(--kb-sage, #047857)', fontSize: 12 }}>
          {feedback}
        </div>
      )}
      {error && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', fontSize: 13, marginBottom: 10 }}>加载失败：{error}</div>}
      {loading && items.length === 0 && <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>加载中…</div>}

      {!loading && grouped === null && (
        <DocumentsTableView
          items={items}
          lineLabels={lineLabels}
          editable={editable}
          busyKey={busyKey}
          selectedIds={selected}
          onToggleSelect={toggleSelect}
          onTogglePin={handleTogglePin}
          onOpenNode={(id) => navigate(`${basePath}/nodes/${encodeURIComponent(id)}?kind=document`)}
          onOpenStoryline={(lineKey) => navigate(`${basePath}/storylines/${encodeURIComponent(lineKey)}`)}
          onRemoveFromStoryline={handleRemoveFromStoryline}
        />
      )}

      {!loading && grouped !== null && (
        grouped.length === 0 ? (
          <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, border: '1px dashed var(--kb-line, #d1d5db)', borderRadius: 8, padding: 20, textAlign: 'center' }}>
            当前条件下没有文档节点。
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {grouped.map(([key, groupItems]) => (
              <section key={key || '__unassigned'}>
                <h2 style={{ fontSize: 14, margin: '0 0 8px', color: 'var(--kb-ink-2, #4b5563)' }}>
                  {(groupBy === 'line' ? lineLabels.get(key) : key) || '待归属'}（{groupItems.length}）
                </h2>
                <DocumentsTableView
                  items={groupItems}
                  lineLabels={lineLabels}
                  editable={editable}
                  busyKey={busyKey}
                  selectedIds={selected}
                  onToggleSelect={toggleSelect}
                  onTogglePin={handleTogglePin}
                  onOpenNode={(id) => navigate(`${basePath}/nodes/${encodeURIComponent(id)}?kind=document`)}
                  onOpenStoryline={(lineKey) => navigate(`${basePath}/storylines/${encodeURIComponent(lineKey)}`)}
                  onRemoveFromStoryline={handleRemoveFromStoryline}
                />
              </section>
            ))}
          </div>
        )
      )}

      {(offset > 0 || hasMore) && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 14, gap: 10 }}>
          <span style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>
            第 {Math.floor(offset / pageSize) + 1} 页（{offset + 1}–{Math.min(offset + items.length, total)} / {total}）
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              disabled={offset === 0 || loading}
              onClick={() => setOffset(Math.max(0, offset - pageSize))}
              style={{ ...selectStyle, cursor: offset === 0 ? 'default' : 'pointer', opacity: offset === 0 ? 0.5 : 1 }}
            >
              上一页
            </button>
            <button
              type="button"
              disabled={!hasMore || loading}
              onClick={() => setOffset(offset + pageSize)}
              style={{ ...selectStyle, cursor: !hasMore ? 'default' : 'pointer', opacity: !hasMore ? 0.5 : 1 }}
            >
              下一页
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- 2. 节点详情页 (/knowledge/nodes/:id?kind=... & /kb/nodes/:id?kind=...) ---------- */
export function NodeDetailPage() {
  const { basePath } = useKnowledgeShell();
  const { id } = useParams<{ id: string }>();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { workspaceId } = useWorkspaceContext();
  const rawKind = params.get('kind');
  const kind: KnowledgeSourceKind = isSourceKind(rawKind) ? rawKind : 'document';
  const scopeId = params.get('scopeId') || undefined;
  const boardCtx: BoardContext = useMemo(() => ({ workspaceId, scopeId }), [workspaceId, scopeId]);

  const [node, setNode] = useState<KnowledgeNodeItem | null>(null);
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadNode = useCallback(() => {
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

  useEffect(() => loadNode(), [loadNode]);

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
        <ViewMetaBar meta={meta} sourceRefs={['/api/v1/knowledge/nodes/:id', '/api/v1/knowledge/nodes/:id/evidence']} compact />
      </div>

      {error && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', fontSize: 13, marginBottom: 10 }}>加载失败：{error}</div>}
      {loading && !node && <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>加载中…</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {node && (
          <NodeDetailView
            node={node}
            onTogglePin={node.kind === 'document' ? handleTogglePin : undefined}
            onOpenStoryline={(lineKey) => navigate(`${basePath}/storylines/${encodeURIComponent(lineKey)}`)}
          />
        )}
        {id && (
          <KbNodeEvidenceSection
            ctx={boardCtx}
            nodeId={id}
            kind={kind}
            onMembershipChanged={loadNode}
          />
        )}
        {id && kind === 'discussion' && (
          <KbDiscussionDeepDive ctx={boardCtx} id={id} />
        )}
      </div>
    </div>
  );
}

/* ---------- 3. 路由 / 概念管理页 (/knowledge/routes & /kb/routes) ---------- */
export function RoutesRegistryPage() {
  const { workspaceId } = useWorkspaceContext();
  const [params, setParams] = useSearchParams();
  const rawTab = params.get('tab');
  const activeTab: 'registry' | 'mounts' | 'rules' =
    rawTab === 'mounts' || rawTab === 'rules' ? rawTab : 'registry';
  const boardCtx: BoardContext = useMemo(() => ({ workspaceId }), [workspaceId]);

  const [kindFilter, setKindFilter] = useState<'' | 'axis' | 'topic' | 'entity'>('');
  const [q, setQ] = useState('');
  const [newKind, setNewKind] = useState<'topic' | 'entity' | 'axis'>('topic');
  const [newAxis, setNewAxis] = useState<'knowledge' | 'projects' | 'people'>('knowledge');
  const [newName, setNewName] = useState('');
  const [entries, setEntries] = useState<RegistryEntryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [catalogTick, setCatalogTick] = useState(0);

  const catalog = useConceptCatalog(boardCtx, catalogTick);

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
      setCatalogTick((v) => v + 1);
    } catch (e: any) {
      setFeedback(`写入失败：${e?.message ?? String(e)}`);
    }
  };

  const handleDecide = async (id: string, state: 'confirmed' | 'rejected') => {
    try {
      await knowledgeApi.decideRegistryEntry(id, state);
      setFeedback(state === 'confirmed' ? '候选已确认。' : '候选已驳回。');
      load();
      setCatalogTick((v) => v + 1);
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

  const switchTab = (tab: 'registry' | 'mounts' | 'rules') => {
    const next = new URLSearchParams(params);
    if (tab === 'registry') next.delete('tab');
    else next.set('tab', tab);
    setParams(next, { replace: false });
  };

  const tabBtn = (tab: 'registry' | 'mounts' | 'rules', label: string, first = false) => {
    const active = activeTab === tab;
    return (
      <button
        key={tab}
        type="button"
        onClick={() => switchTab(tab)}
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

  const candidateCount = entries.filter((e) => e.state === 'candidate').length;
  const rulesCount = catalog.data?.rules.length ?? 0;

  return (
    <div style={pageStyle}>
      <KnowledgeNavBar />
      <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>概念与路由管理</h1>
      <p style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, margin: '0 0 14px' }}>
        管理当前工作区的三轴概念、议题概念与主体条目；支持候选审批、别名维护、三轴父子挂载及已确认路由规则浏览。
      </p>

      <div style={{ marginBottom: 14 }}>
        <div style={{ display: 'inline-flex', border: '1px solid var(--kb-line, #d1d5db)', borderRadius: 6, overflow: 'hidden', flexWrap: 'wrap' }}>
          {tabBtn('registry', `注册表与候选审批${candidateCount ? `（${candidateCount}）` : ''}`, true)}
          {tabBtn('mounts', '三轴概念与挂载')}
          {tabBtn('rules', `已确认路由规则（${rulesCount}）`)}
        </div>
      </div>

      {activeTab === 'registry' && (
        <>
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

            <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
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
        </>
      )}

      {activeTab === 'mounts' && (
        <KbConceptMountsPanel
          ctx={boardCtx}
          catalog={catalog.data}
          loading={catalog.loading}
          error={catalog.error}
          onMutated={() => {
            catalog.reload();
            load();
          }}
        />
      )}

      {activeTab === 'rules' && (
        <KbConfirmedRoutingRulesPanel
          rules={catalog.data?.rules ?? []}
          loading={catalog.loading}
          error={catalog.error}
        />
      )}
    </div>
  );
}

/* ---------- 4. 入库进度页 (/knowledge/ingest & /kb/ingest) ---------- */
export function IngestProgressPage() {
  const { workspaceId } = useWorkspaceContext();
  const { insideShell } = useKnowledgeShell();
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [pinsOffset, setPinsOffset] = useState(0);
  const [failuresOffset, setFailuresOffset] = useState(0);
  const [refreshTick, setRefreshTick] = useState(0);

  const [progress, setProgress] = useState<IngestProgressData | null>(null);
  const [daily, setDaily] = useState<DailyIngestRow[]>([]);
  const [pins, setPins] = useState<IngestPinRow[]>([]);
  const [hasMorePins, setHasMorePins] = useState(false);
  const [failures, setFailures] = useState<IngestFailureRow[]>([]);
  const [hasMoreFailures, setHasMoreFailures] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPinsOffset(0);
    setFailuresOffset(0);
  }, [workspaceId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([
      knowledgeApi.getIngestProgress(),
      knowledgeApi.getIngestDaily(days),
      knowledgeApi.getIngestPins(pageSize + 1, pinsOffset),
      knowledgeApi.getIngestFailures(pageSize + 1, failuresOffset),
    ])
      .then(([p, d, pn, f]) => {
        if (cancelled) return;
        setProgress(p);
        setDaily(d);
        setHasMorePins(pn.length > pageSize);
        setPins(pn.slice(0, pageSize));
        setHasMoreFailures(f.length > pageSize);
        setFailures(f.slice(0, pageSize));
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
  }, [workspaceId, days, pinsOffset, failuresOffset, refreshTick]);

  const ctrlStyle = {
    padding: '5px 10px',
    borderRadius: 6,
    border: '1px solid var(--kb-line, #d1d5db)',
    background: 'var(--kb-surface, #ffffff)',
    color: 'var(--kb-ink, #111827)',
    fontSize: 12,
    cursor: 'pointer',
  } as const;

  const renderPager = (offset: number, hasMore: boolean, onChange: (next: number) => void) =>
    offset > 0 || hasMore ? (
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--kb-line-soft, #f3f4f6)', fontSize: 12 }}>
        <span style={{ color: 'var(--kb-ink-3, #6b7280)' }}>第 {Math.floor(offset / pageSize) + 1} 页</span>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            disabled={offset === 0 || loading}
            onClick={() => onChange(Math.max(0, offset - pageSize))}
            style={{ ...ctrlStyle, opacity: offset === 0 ? 0.5 : 1 }}
          >
            上一页
          </button>
          <button
            type="button"
            disabled={!hasMore || loading}
            onClick={() => onChange(offset + pageSize)}
            style={{ ...ctrlStyle, opacity: !hasMore ? 0.5 : 1 }}
          >
            下一页
          </button>
        </div>
      </div>
    ) : null;

  return (
    <div style={pageStyle}>
      <KnowledgeNavBar />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <div>
          <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>知识入库进度</h1>
          <p style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, margin: 0 }}>
            实测展示会议、文档、群讨论三类来源的工作区入库计数、近 {days} 天趋势、关键文档与失败清单。
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <select
            aria-label="入库趋势时间范围"
            value={days}
            onChange={(e) => setDays(Number(e.target.value) as 7 | 30 | 90)}
            style={ctrlStyle}
          >
            <option value={7}>近 7 天</option>
            <option value={30}>近 30 天</option>
            <option value={90}>近 90 天</option>
          </select>
          <button type="button" disabled={loading} onClick={() => setRefreshTick((v) => v + 1)} style={ctrlStyle}>
            {loading ? '刷新中…' : '刷新进度'}
          </button>
        </div>
      </div>

      {error && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', fontSize: 13, marginBottom: 10 }}>加载失败：{error}</div>}
      {loading && !progress && <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>加载中…</div>}
      {progress && (
        <IngestProgressView
          progress={progress}
          daily={daily}
          pins={pins}
          failures={failures}
          variant={insideShell ? 'studio' : 'classic'}
          pinsPager={renderPager(pinsOffset, hasMorePins, setPinsOffset)}
          failuresPager={renderPager(failuresOffset, hasMoreFailures, setFailuresOffset)}
        />
      )}
    </div>
  );
}

/* ---------- 5. 运行状况页 (/knowledge/runs & /kb/runs) ---------- */
export function RunsStatusPage() {
  const { workspaceId } = useWorkspaceContext();
  const { user } = useAuth();
  const [latestQc, setLatestQc] = useState<QcDay | null>(null);
  const [failureCount, setFailureCount] = useState(0);
  const [resplitCount, setResplitCount] = useState(0);
  const [reviewCount, setReviewCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [runningQc, setRunningQc] = useState(false);
  const [runsTick, setRunsTick] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const runsCtx: BoardContext = useMemo(() => ({ workspaceId }), [workspaceId]);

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
      setRunsTick((v) => v + 1);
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
        汇总每日质检体检、入库死信、自愈重拆队列、待人工复核积压与各后台流水线真实运行记录。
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
      {user?.isSuperAdmin && <ArchiveChainSection />}
      <KbPipelineRunsSection ctx={runsCtx} refreshSignal={runsTick} />
    </div>
  );
}
