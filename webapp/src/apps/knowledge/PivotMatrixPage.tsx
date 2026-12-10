// webapp/src/apps/knowledge/PivotMatrixPage.tsx
// App 2 · 知识透视矩阵（ADR-006 A3.2）
// - 17 维任意选行列、一键互换、来源过滤、行列筛选、隐藏 0、排序、行列合计与总计
// - 「能力 × 项目矩阵」作为内置预设视图直接切换，保留深链兼容
// - 真实读取 GET /api/v1/knowledge/pivot，带 ViewMeta 数据源指示条；无数据时如实展示空态

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useWorkspaceContext } from '../../shared';
import { ViewMetaBar } from '../../shared/ViewMetaBar';
import type { ViewMeta } from '../../shared/viewMeta';
import { CapabilityMatrixPage } from './CapabilityMatrixPage';
import { KnowledgeNavBar } from './KnowledgeNavBar';
import { knowledgeApi } from './knowledgeApi';
import {
  PIVOT_DIMENSION_LABELS,
  PIVOT_DIMENSION_LIST,
  PIVOT_PRESETS,
  buildPivotTable,
  isPivotDimension,
  swapAxes,
  type KnowledgePivotData,
  type KnowledgeSourceKind,
  type PivotDimension,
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

export function PivotMatrixPage() {
  const { workspaceId } = useWorkspaceContext();
  const [params, setParams] = useSearchParams();

  const presetParam = params.get('preset');
  const isCapabilityPreset = presetParam === 'capability-matrix';

  const rowDim: PivotDimension = isPivotDimension(params.get('row')) ? (params.get('row') as PivotDimension) : 'subject';
  const colDim: PivotDimension = isPivotDimension(params.get('col')) ? (params.get('col') as PivotDimension) : 'nodeType';
  const sourceParam = params.get('source');
  const source: '' | KnowledgeSourceKind =
    isSourceKind(sourceParam) ? sourceParam : '';
  const scopeId = params.get('scopeId') || undefined;
  const hideZero = params.get('hideZero') !== '0';
  const sortBy = params.get('sort') === 'label_asc' ? 'label_asc' : 'total_desc';

  const [rowFilter, setRowFilter] = useState(params.get('qRow') ?? '');
  const [colFilter, setColFilter] = useState(params.get('qCol') ?? '');
  const [data, setData] = useState<KnowledgePivotData | null>(null);
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [loading, setLoading] = useState(false);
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
    if (isCapabilityPreset) return;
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
  }, [workspaceId, isCapabilityPreset, rowDim, colDim, source, scopeId]);

  const table = useMemo(() => {
    if (!data) return null;
    return buildPivotTable(data, { rowFilter, colFilter, hideZero, sortBy });
  }, [data, rowFilter, colFilter, hideZero, sortBy]);

  const activePresetId = useMemo(() => {
    if (isCapabilityPreset) return 'capability-matrix';
    const hit = PIVOT_PRESETS.find((p) => p.mode === 'pivot' && p.row === rowDim && p.col === colDim);
    return hit?.id ?? null;
  }, [isCapabilityPreset, rowDim, colDim]);

  const applyPreset = (preset: PivotPreset) => {
    if (preset.mode === 'capability') {
      updateParams({ preset: 'capability-matrix' });
    } else {
      updateParams({ preset: null, row: preset.row, col: preset.col });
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
            {isCapabilityPreset
              ? '按项目统计标注了各能力的文档数；先在文档上标注能力，矩阵才有内容。'
              : '任意选择 17 个维度做行列交叉统计，支持互换、筛选、隐藏 0 与实时合计。'}
          </p>
        </div>
        {!isCapabilityPreset && <ViewMetaBar meta={meta} sourceRefs={['/api/v1/knowledge/pivot']} compact />}
      </div>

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

          {loading && !data && <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>加载中…</div>}

          {data && table && (
            <>
              <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 12, marginBottom: 8, display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                <span>
                  显示 {table.rows.length} 行 × {table.cols.length} 列（非空 {table.nonZeroCells}/{table.totalCells} 格）
                </span>
                <span>当前表总计：{table.grandTotal}</span>
                <span>
                  接口口径：覆盖 {data.countedPairs}/{data.pairCount} 条成员配对 · 原始总计 {data.grandTotal}
                </span>
              </div>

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
                      命中 {selectedCell.count} 条证据配对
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
                </section>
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
  onChange,
}: {
  ariaLabel: string;
  value: PivotDimension;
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
          {PIVOT_DIMENSION_LIST.filter((d) => d.group === group).map((d) => (
            <option key={d.key} value={d.key}>
              {d.label}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
