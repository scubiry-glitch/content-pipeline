import { ContentSkeleton } from '../../shared/LoadingFrame';
import { withKnowledgeReturn } from '../../shared/knowledgeReturn';
import { useLocation } from 'react-router-dom';
// webapp/src/apps/knowledge/PivotMatrixPage.tsx
// App 2 · 知识透视矩阵（ADR-006 A3.2）
// - 维度任意选行列、一键互换、来源过滤、行列筛选、隐藏 0、排序、行列合计与总计
// - 「能力 × 项目矩阵」作为内置预设视图直接切换，保留深链兼容
// - 真实读取 GET /api/v1/knowledge/pivot，带 ViewMeta 数据源指示条；无数据时如实展示空态
// - A3.7：空维度置灰、时间轴只展开近 N 个月、格子默认按去重节点计、单元格下钻证据、提示未挂线材料

import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useWorkspaceContext } from '../../shared';
import { nodeLink, storyLink } from '../../shared/appLinks';
import { ViewMetaBar } from '../../shared/ViewMetaBar';
import type { ViewMeta } from '../../shared/viewMeta';
import { AttentionMatrixPanel } from './AttentionMatrixView';
import { CapabilityMatrixPage } from './CapabilityMatrixPage';
import { KnowledgeNavBar } from './KnowledgeNavBar';
import { knowledgeApi } from './knowledgeApi';
import {
  DEFAULT_PIVOT_AXES,
  PIVOT_DIMENSION_LABELS,
  PIVOT_DIMENSION_LIST,
  PIVOT_PRESETS,
  buildPivotTable,
  dimensionAvailability,
  isPivotDimension,
  isTimeDimension,
  swapAxes,
  type KnowledgePivotData,
  type KnowledgeSourceKind,
  type PivotDimension,
  type PivotDimensionCoverage,
  type PivotMetric,
  type PivotPreset,
} from './pivotModel';
import { isSourceKind } from './sourceKinds';
import { PivotTableView, type SelectedPivotCell } from './PivotTableView';

const SOURCE_OPTIONS: ReadonlyArray<{ value: '' | KnowledgeSourceKind; label: string }> = [
  { value: '', label: '全部来源' },
  { value: 'document', label: '仅文档' },
  { value: 'meeting_question', label: '仅会议问题' },
  { value: 'discussion', label: '仅群讨论' },
  { value: 'meeting_signal', label: '仅会议信号' },
];

const DIMENSION_GROUPS = ['骨架', '三轴概念', '来源与质量', '时间', '分面'] as const;

const KIND_LABEL: Record<KnowledgeSourceKind, string> = {
  document: '文档',
  meeting_question: '会议问题',
  discussion: '群讨论',
  meeting_signal: '会议信号',
};

const MONTH_OPTIONS = [
  { value: 6, label: '近 6 个月' },
  { value: 12, label: '近 12 个月' },
  { value: 24, label: '近 24 个月' },
  { value: 0, label: '全部时间' },
];

export function PivotMatrixPage() {
  const location = useLocation();
  const { workspaceId } = useWorkspaceContext();
  const [params, setParams] = useSearchParams();

  const presetParam = params.get('preset');
  const isCapabilityPreset = presetParam === 'capability-matrix';
  // A3.8：默认打开战略注意力；带行列或预设参数的旧深链仍落到自定义透视。
  const viewParam = params.get('view');
  const view: 'attention' | 'custom' =
    viewParam === 'custom' || (viewParam !== 'attention' && (params.has('row') || params.has('col') || params.has('preset')))
      ? 'custom'
      : 'attention';

  const rowDim: PivotDimension = isPivotDimension(params.get('row'))
    ? (params.get('row') as PivotDimension)
    : DEFAULT_PIVOT_AXES.row;
  const colDim: PivotDimension = isPivotDimension(params.get('col'))
    ? (params.get('col') as PivotDimension)
    : DEFAULT_PIVOT_AXES.col;
  const sourceParam = params.get('source');
  const source: '' | KnowledgeSourceKind =
    isSourceKind(sourceParam) ? sourceParam : '';
  const scopeId = params.get('scopeId') || undefined;
  const hideZero = params.get('hideZero') !== '0';
  const sortBy = params.get('sort') === 'label_asc' ? 'label_asc' : 'total_desc';
  const metric: PivotMetric = params.get('metric') === 'pairs' ? 'pairs' : 'nodes';
  const monthsParam = Number(params.get('months'));
  const months = MONTH_OPTIONS.some((o) => o.value === monthsParam) && params.get('months') !== null ? monthsParam : 12;
  const hasTimeAxis = isTimeDimension(rowDim) || isTimeDimension(colDim);

  const [rowFilter, setRowFilter] = useState(params.get('qRow') ?? '');
  const [colFilter, setColFilter] = useState(params.get('qCol') ?? '');
  const [data, setData] = useState<KnowledgePivotData | null>(null);
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedCell, setSelectedCell] = useState<SelectedPivotCell | null>(null);

  const updateParams = (patch: Record<string, string | null | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === undefined || v === '') next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: false });
  };

  useEffect(() => {
    if (isCapabilityPreset || view !== 'custom') return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSelectedCell(null);
    knowledgeApi
      .getPivot({
        row: rowDim,
        col: colDim,
        source: source || undefined,
        scopeId,
        months,
      })
      .then((res) => {
        if (cancelled) return;
        setData(res.data);
        setMeta(res.meta);
      })
      .catch((e) => {
        if (cancelled) return;
        setData(null);
        setMeta(null);
        setError(String(e?.message ?? e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, isCapabilityPreset, view, rowDim, colDim, source, scopeId, months]);

  // 接口未返回去重节点数（旧版本）时如实回落到配对口径。
  const effectiveMetric: PivotMetric = data && data.nodeCount === undefined ? 'pairs' : metric;
  const table = useMemo(() => {
    if (!data) return null;
    return buildPivotTable(data, { rowFilter, colFilter, hideZero, sortBy, metric: effectiveMetric });
  }, [data, rowFilter, colFilter, hideZero, sortBy, effectiveMetric]);

  const selectedDetail = useMemo(() => {
    if (!data || !selectedCell) return null;
    return data.cells.find((c) => c.row === selectedCell.rowId && c.col === selectedCell.colId) ?? null;
  }, [data, selectedCell]);
  const selectedStoryKey = selectedCell
    ? rowDim === 'storyline'
      ? selectedCell.rowId
      : colDim === 'storyline'
        ? selectedCell.colId
        : null
    : null;

  const activePresetId = useMemo(() => {
    if (isCapabilityPreset) return 'capability-matrix';
    const hit = PIVOT_PRESETS.find((p) => p.mode === 'pivot' && p.row === rowDim && p.col === colDim);
    return hit?.id ?? null;
  }, [isCapabilityPreset, rowDim, colDim]);

  const applyPreset = (preset: PivotPreset) => {
    if (preset.mode === 'capability') {
      updateParams({ view: 'custom', preset: 'capability-matrix' });
    } else {
      updateParams({ view: 'custom', preset: null, row: preset.row, col: preset.col });
    }
  };

  const handleSwap = () => {
    const next = swapAxes(rowDim, colDim);
    updateParams({ preset: null, row: next.row, col: next.col });
  };

  return (
    <div style={{ padding: '24px 16px', maxWidth: 1360, margin: '0 auto' }}>
      <KnowledgeNavBar />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div>
          <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>知识透视矩阵</h1>
          <p style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, margin: 0 }}>
            {view === 'attention'
              ? '默认视角：战略注意力。每个方向、每条线最近几周投入了多少，哪些在升温、哪些在冷却。'
              : isCapabilityPreset
              ? '按项目统计标注了各能力的文档数；先在文档上标注能力，矩阵才有内容。'
              : '任选两个维度做行列交叉统计；点格子可下钻到具体证据。没有数据的维度会置灰。'}
          </p>
        </div>
        {view === 'custom' && !isCapabilityPreset && (
          <ViewMetaBar meta={meta} sourceRefs={['/api/v1/knowledge/pivot']} compact />
        )}
      </div>

      {/* 视角切换 */}
      <div role="tablist" aria-label="透视视角" style={{ display: 'flex', gap: 0, marginBottom: 14, borderBottom: '1px solid var(--kb-line, #e5e7eb)' }}>
        {(
          [
            { id: 'attention', label: '战略注意力' },
            { id: 'custom', label: '自定义透视' },
          ] as const
        ).map((t) => {
          const active = view === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() =>
                updateParams(
                  t.id === 'attention'
                    ? { view: null, row: null, col: null, preset: null }
                    : { view: 'custom' },
                )
              }
              style={{
                padding: '8px 14px',
                fontSize: 14,
                border: 0,
                borderBottom: active ? '2px solid var(--kb-accent, #C25E3B)' : '2px solid transparent',
                background: 'transparent',
                color: active ? 'var(--kb-ink, #1B242B)' : 'var(--kb-ink-3, #6b7280)',
                fontWeight: active ? 600 : 400,
                cursor: 'pointer',
                marginBottom: -1,
              }}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {view === 'attention' ? (
        <AttentionMatrixPanel workspaceId={workspaceId} scopeId={scopeId} />
      ) : (
        <>
        {/* 预设切换条 */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }} role="tablist" aria-label="透视预设">
          {PIVOT_PRESETS.map((p) => {
            const active = activePresetId === p.id;
            return (
              <button
                key={p.id}
                type="button"
                role="tab"
                aria-selected={active}
                title={p.description}
                onClick={() => applyPreset(p)}
                style={{
                  padding: '6px 12px',
                  borderRadius: 999,
                  fontSize: 13,
                  cursor: 'pointer',
                  border: active ? '1px solid var(--kb-accent, #2563eb)' : '1px solid var(--kb-line, #d1d5db)',
                  background: active ? 'var(--kb-accent-soft, #eff6ff)' : 'var(--kb-surface, #ffffff)',
                  color: active ? 'var(--kb-accent, #1d4ed8)' : 'var(--kb-ink-2, #374151)',
                  fontWeight: active ? 600 : 400,
                }}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        {isCapabilityPreset ? (
          <CapabilityMatrixPage embedded />
        ) : (
          <>
            {/* 维度与筛选工具栏 */}
            <div
              style={{
                display: 'flex',
                gap: 10,
                flexWrap: 'wrap',
                alignItems: 'center',
                padding: '10px 12px',
                background: 'var(--kb-surface-2, #f9fafb)',
                border: '1px solid var(--kb-line, #e5e7eb)',
                borderRadius: 8,
                marginBottom: 12,
                fontSize: 13,
              }}
            >
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span style={{ color: 'var(--kb-ink-2, #4b5563)', fontWeight: 600 }}>行</span>
                <DimensionSelect
                  ariaLabel="行维度"
                  value={rowDim}
                  coverage={data?.coverage}
                  onChange={(v) => updateParams({ preset: null, row: v })}
                />
              </label>

              <button
                type="button"
                onClick={handleSwap}
                title="互换行维度与列维度"
                style={{
                  padding: '5px 10px',
                  borderRadius: 6,
                  border: '1px solid var(--kb-line, #d1d5db)',
                  background: 'var(--kb-surface, #fff)',
                  cursor: 'pointer',
                  fontSize: 13,
                }}
              >
                ⇄ 互换
              </button>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span style={{ color: 'var(--kb-ink-2, #4b5563)', fontWeight: 600 }}>列</span>
                <DimensionSelect
                  ariaLabel="列维度"
                  value={colDim}
                  coverage={data?.coverage}
                  onChange={(v) => updateParams({ preset: null, col: v })}
                />
              </label>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span style={{ color: 'var(--kb-ink-2, #4b5563)' }}>来源</span>
                <select
                  aria-label="来源过滤"
                  value={source}
                  onChange={(e) => updateParams({ source: e.target.value || null })}
                  style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', background: 'var(--kb-surface, #fff)' }}
                >
                  {SOURCE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <input
                type="search"
                aria-label="筛选行"
                placeholder={`筛选${PIVOT_DIMENSION_LABELS[rowDim]}…`}
                value={rowFilter}
                onChange={(e) => setRowFilter(e.target.value)}
                style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', width: 140 }}
              />

              <input
                type="search"
                aria-label="筛选列"
                placeholder={`筛选${PIVOT_DIMENSION_LABELS[colDim]}…`}
                value={colFilter}
                onChange={(e) => setColFilter(e.target.value)}
                style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', width: 140 }}
              />

              {hasTimeAxis && (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ color: 'var(--kb-ink-2, #4b5563)' }}>时间</span>
                  <select
                    aria-label="时间范围"
                    value={months}
                    onChange={(e) => updateParams({ months: e.target.value === '12' ? null : e.target.value })}
                    style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', background: 'var(--kb-surface, #fff)' }}
                  >
                    {MONTH_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span style={{ color: 'var(--kb-ink-2, #4b5563)' }}>计数</span>
                <select
                  aria-label="计数口径"
                  value={effectiveMetric}
                  disabled={Boolean(data && data.nodeCount === undefined)}
                  onChange={(e) => updateParams({ metric: e.target.value === 'pairs' ? 'pairs' : null })}
                  title="去重节点：同一条材料在一个格子里只算一次；配对：材料挂在几条线上就算几次"
                  style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', background: 'var(--kb-surface, #fff)' }}
                >
                  <option value="nodes">去重节点</option>
                  <option value="pairs">线–来源配对</option>
                </select>
              </label>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={hideZero}
                  onChange={(e) => updateParams({ hideZero: e.target.checked ? null : '0' })}
                />
                <span>隐藏 0</span>
              </label>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
                <span style={{ color: 'var(--kb-ink-2, #4b5563)' }}>排序</span>
                <select
                  aria-label="排序方式"
                  value={sortBy}
                  onChange={(e) => updateParams({ sort: e.target.value === 'label_asc' ? 'label_asc' : null })}
                  style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', background: 'var(--kb-surface, #fff)' }}
                >
                  <option value="total_desc">按合计降序</option>
                  <option value="label_asc">按名称排序</option>
                </select>
              </label>
            </div>

            {error && (
              <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', padding: '10px 12px', background: 'var(--kb-rose-soft, #fef2f2)', borderRadius: 8, marginBottom: 12 }}>
                加载透视数据失败：{error}
              </div>
            )}

            {loading && !data && <ContentSkeleton variant="list" rows={6} label="正在加载透视矩阵…" showBar />}

            {data && table && (
              <>
                <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 12, marginBottom: 8, display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                  <span>
                    显示 {table.rows.length} 行 × {table.cols.length} 列（非空 {table.nonZeroCells}/{table.totalCells} 格）
                  </span>
                  <span>
                    当前表合计：{table.grandTotal}
                    {effectiveMetric === 'nodes' && data.nodeCount !== undefined && (
                      <>（格子之和；同一材料落在多个格子会重复，去重后共 {data.nodeCount} 条）</>
                    )}
                  </span>
                  <span>
                    接口口径：覆盖 {data.countedPairs}/{data.pairCount} 条成员配对 · 原始配对总计 {data.grandTotal}
                  </span>
                </div>
                {data.unroutedNodes !== undefined && data.unroutedNodes > 0 && (
                  <div
                    role="note"
                    style={{
                      fontSize: 12,
                      color: 'var(--kb-ink-2, #4b5563)',
                      background: 'var(--kb-surface-2, #f9fafb)',
                      border: '1px dashed var(--kb-line, #d1d5db)',
                      borderRadius: 6,
                      padding: '6px 10px',
                      marginBottom: 8,
                    }}
                  >
                    本表只统计已挂到故事线上的材料。当前范围另有 <strong>{data.unroutedNodes}</strong>{' '}
                    条材料还没挂到任何线，不在表中。
                  </div>
                )}

                <PivotTableView
                  table={table}
                  rowDim={rowDim}
                  colDim={colDim}
                  selectedCell={selectedCell}
                  onSelectCell={setSelectedCell}
                />

                {selectedCell && (
                  <section
                    aria-label="选中单元格摘要"
                    style={{
                      marginTop: 12,
                      padding: '12px 14px',
                      border: '1px solid var(--kb-accent-soft, #dbeafe)',
                      background: 'var(--kb-accent-soft, #eff6ff)',
                      borderRadius: 8,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 12,
                      flexWrap: 'wrap',
                      fontSize: 13,
                    }}
                  >
                    <div>
                      <strong>
                        {PIVOT_DIMENSION_LABELS[rowDim]}「{selectedCell.rowLabel}」 × {PIVOT_DIMENSION_LABELS[colDim]}「{selectedCell.colLabel}」
                      </strong>
                      <span style={{ marginLeft: 10, color: 'var(--kb-accent, #1d4ed8)', fontWeight: 700 }}>
                        {effectiveMetric === 'nodes' ? `${selectedCell.count} 条材料` : `${selectedCell.count} 条线–来源配对`}
                      </span>
                      {table.grandTotal > 0 && (
                        <span style={{ marginLeft: 10, color: 'var(--kb-ink-2, #4b5563)' }}>
                          占当前表 {((selectedCell.count / table.grandTotal) * 100).toFixed(1)}%
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedCell(null)}
                      style={{ fontSize: 12, padding: '3px 8px', borderRadius: 4, border: '1px solid var(--kb-accent, #93c5fd)', background: 'var(--kb-surface, #fff)', cursor: 'pointer' }}
                    >
                      取消选中
                    </button>
                    <div style={{ flexBasis: '100%' }}>
                      {selectedStoryKey && (
                        <div style={{ marginBottom: 6 }}>
                          <Link to={storyLink(selectedStoryKey, { scopeId, source: source || undefined })}>打开这条故事线 →</Link>
                        </div>
                      )}
                      {selectedDetail?.samples && selectedDetail.samples.length > 0 ? (
                        <>
                          <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 12, marginBottom: 4 }}>
                            最近 {selectedDetail.samples.length} 条
                            {selectedDetail.nodes !== undefined && selectedDetail.nodes > selectedDetail.samples.length
                              ? `（共 ${selectedDetail.nodes} 条）`
                              : ''}
                            ：
                          </div>
                          <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 3 }}>
                            {selectedDetail.samples.map((n) => (
                              <li key={n.kind + n.id}>
                                <span style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 12, marginRight: 6 }}>
                                  {n.at ? n.at.slice(0, 10) : '无日期'} · {KIND_LABEL[n.kind] ?? n.kind}
                                </span>
                                <Link to={withKnowledgeReturn(nodeLink(n.id, n.kind, scopeId), location.pathname + location.search)}>{n.title || '（无标题）'}</Link>
                              </li>
                            ))}
                          </ul>
                        </>
                      ) : (
                        <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 12 }}>接口未返回这一格的证据样本。</div>
                      )}
                    </div>
                  </section>
                )}
              </>
            )}
          </>
        )}
        </>
      )}
    </div>
  );
}

function DimensionSelect({
  ariaLabel,
  value,
  coverage,
  onChange,
}: {
  ariaLabel: string;
  value: PivotDimension;
  coverage?: Partial<Record<PivotDimension, PivotDimensionCoverage>>;
  onChange: (next: PivotDimension) => void;
}) {
  return (
    <select
      aria-label={ariaLabel}
      value={value}
      onChange={(e) => onChange(e.target.value as PivotDimension)}
      style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', background: 'var(--kb-surface, #fff)' }}
    >
      {DIMENSION_GROUPS.map((group) => (
        <optgroup key={group} label={group}>
          {PIVOT_DIMENSION_LIST.filter((d) => d.group === group).map((d) => {
            const state = dimensionAvailability(coverage?.[d.key]);
            return (
              <option key={d.key} value={d.key} disabled={state === 'empty' && d.key !== value}>
                {d.label}
                {state === 'empty' ? '（无数据）' : state === 'single' ? '（仅 1 个值）' : ''}
              </option>
            );
          })}
        </optgroup>
      ))}
    </select>
  );
}
