import { ContentSkeleton } from '../../shared/LoadingFrame';
import { withKnowledgeReturn } from '../../shared/knowledgeReturn';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useKnowledgeShell } from './KnowledgeShell';
import { useWorkspaceContext } from '../../shared';
import { ViewMetaBar } from '../../shared/ViewMetaBar';
import type { ViewMeta } from '../../shared/viewMeta';
import { knowledgeRequest } from './knowledgeApi';
import { DocumentOwnershipReview } from './DocumentOwnershipReview';
import { dateRangeParams } from './documentsDateRange';
import { KnowledgeNavBar } from './KnowledgeNavBar';
import { boardUrl, pageSize, tierLabel, type BoardContext } from './OperationsControls';
import { storiesApi } from './storiesApi';
import { DocumentsTableView, type KnowledgeNodeItem } from './KnowledgeOpsViews';
import { DocumentFilters } from './DocumentFilters';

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

export function DocumentsPage() {
  const { basePath } = useKnowledgeShell();
  const { workspaceId } = useWorkspaceContext();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const scopeId = params.get('scopeId') || undefined;
  const boardCtx: BoardContext = useMemo(() => ({ workspaceId, scopeId }), [workspaceId, scopeId]);

  const q = params.get('q') ?? '';
  const tier = params.get('tier') ?? '';
  const membership = params.get('membership') ?? '';
  const pinned = params.get('pinned') ?? '';
  const fromDate = params.get('fromDate') ?? '';
  const toDate = params.get('toDate') ?? '';
  const rawGroup = params.get('groupBy');
  const groupBy = rawGroup === 'tier' || rawGroup === 'line' || rawGroup === 'subject' ? rawGroup : 'none';
  const rawOffset = Number(params.get('offset'));
  const offset = Number.isInteger(rawOffset) && rawOffset > 0 && rawOffset <= 2147483647 ? rawOffset : 0;
  const updateFilter = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'offset' && key !== 'groupBy') next.delete('offset');
    setSelected(new Set());
    setParams(next, { replace: true });
  };
  const setOffset = (value: number) => updateFilter('offset', value ? String(value) : '');
  const openDocument = (id: string) => {
    const query = new URLSearchParams({ kind: 'document' });
    if (scopeId) query.set('scopeId', scopeId);
    navigate(withKnowledgeReturn(`${basePath}/nodes/${encodeURIComponent(id)}?${query}`, location.pathname + location.search));
  };

  const [items, setItems] = useState<KnowledgeNodeItem[]>([]);
  const [lines, setLines] = useState<{ key: string; label: string }[]>([]);
  const [editable, setEditable] = useState(false);
  const [total, setTotal] = useState(0);
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkLine, setBulkLine] = useState('');
  const [bulkLines, setBulkLines] = useState<{ key: string; label: string }[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [reviewRevision, setReviewRevision] = useState(0);

  useEffect(() => {
    setSelected(new Set());
    setBulkLine('');
    setBulkLines([]);
    setFeedback(null);
  }, [workspaceId, scopeId]);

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
      setFeedback('关键标记未保存，请重试。');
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
      setFeedback('未能移出故事线，请重试。');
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
    if (!selected.size || bulkLines.length) return;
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
  const hasMore = offset + pageSize < total;
  const filterCount = [tier, pinned, fromDate, toDate, groupBy !== 'none'].filter(Boolean).length;
  const clearFilters = () => {
    const next = new URLSearchParams(params);
    for (const key of ['q', 'tier', 'membership', 'pinned', 'fromDate', 'toDate', 'groupBy', 'offset']) next.delete(key);
    setSelected(new Set());
    setParams(next, { replace: true });
  };

  return (
    <div style={pageStyle} className="kb-docs">
      <KnowledgeNavBar />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <div>
          <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>文档</h1>
          <p style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, margin: 0 }}>
            检索已入库文档，标记关键材料或调整故事线归属。
          </p>
        </div>
        {!error && !loading && meta && <ViewMetaBar meta={meta} sourceRefs={['/api/v1/knowledge/documents']} compact />}
      </div>

      <DocumentFilters {...{ q, membership, tier, pinned, fromDate, toDate, groupBy, filterCount, clearFilters, updateFilter }}
        count={loading || error ? undefined : { total, visible: items.length }} />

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
      {error && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', fontSize: 13, marginBottom: 10 }}>文档读取失败，暂时无法显示结果。<button type="button" onClick={() => setReviewRevision(r => r + 1)}>重试</button></div>}
      {loading && <ContentSkeleton variant="list" rows={6} label="正在加载文档…" showBar />}

      {!loading && !error && grouped === null && (
        <DocumentsTableView
          items={items}
          lineLabels={lineLabels}
          editable={editable}
          busyKey={busyKey}
          selectedIds={selected}
          onToggleSelect={toggleSelect}
          onTogglePin={handleTogglePin}
          onOpenNode={openDocument}
          onOpenStoryline={(lineKey) => navigate(`${basePath}/storylines/${encodeURIComponent(lineKey)}${scopeId ? "?scopeId=" + encodeURIComponent(scopeId) : ""}`)}
          onRemoveFromStoryline={handleRemoveFromStoryline}
        />
      )}

      {!loading && !error && grouped !== null && (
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
                  onOpenNode={openDocument}
                  onOpenStoryline={(lineKey) => navigate(`${basePath}/storylines/${encodeURIComponent(lineKey)}${scopeId ? "?scopeId=" + encodeURIComponent(scopeId) : ""}`)}
                  onRemoveFromStoryline={handleRemoveFromStoryline}
                />
              </section>
            ))}
          </div>
        )
      )}

      {!loading && !error && (offset > 0 || hasMore) && (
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
