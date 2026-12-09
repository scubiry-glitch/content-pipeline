// webapp/src/apps/knowledge/PivotTableView.tsx
// 纯渲染透视矩阵表格（支持行列合计、热力着重、单元格选中、诚实空态）
import React from 'react';
import {
  PIVOT_DIMENSION_LABELS,
  type ComputedPivotTable,
  type PivotDimension,
} from './pivotModel';
import { HEAT_ALPHA, HEAT_RANGES, tierOf } from './PivotGrid';

export interface SelectedPivotCell {
  rowId: string;
  rowLabel: string;
  colId: string;
  colLabel: string;
  count: number;
}

export interface PivotTableViewProps {
  table: ComputedPivotTable;
  rowDim: PivotDimension;
  colDim: PivotDimension;
  selectedCell: SelectedPivotCell | null;
  onSelectCell: (cell: SelectedPivotCell) => void;
}

/** 三档热力底色，与 PivotGrid 同源（tierOf/HEAT_ALPHA 单一出处） */
function heatBg(count: number): string {
  const tier = tierOf(count);
  return tier ? `rgba(194, 94, 59, ${HEAT_ALPHA[tier]})` : 'transparent';
}

export function PivotTableView({
  table,
  rowDim,
  colDim,
  selectedCell,
  onSelectCell,
}: PivotTableViewProps) {
  if (table.rows.length === 0 || table.cols.length === 0) {
    return (
      <div
        role="status"
        style={{
          color: 'var(--kb-ink-3, #6b7280)',
          fontSize: 13,
          border: '1px dashed var(--kb-line, #d1d5db)',
          borderRadius: 8,
          padding: 20,
          textAlign: 'center',
        }}
      >
        当前筛选条件下没有可透视的数据。
      </div>
    );
  }

  return (
    <>
    <div style={{ overflow: 'auto', maxHeight: '66vh', border: '1px solid var(--kb-line, #e5e7eb)', borderRadius: 8 }}>
      <table style={{ borderCollapse: 'separate', borderSpacing: 0, fontSize: 13, minWidth: '100%' }}>
        <thead>
          <tr>
            <th
              style={{
                position: 'sticky',
                top: 0,
                left: 0,
                zIndex: 3,
                background: 'var(--kb-surface-2, #f9fafb)',
                borderBottom: '1px solid var(--kb-line, #e5e7eb)',
                borderRight: '1px solid var(--kb-line, #e5e7eb)',
                padding: '8px 12px',
                textAlign: 'left',
                whiteSpace: 'nowrap',
              }}
            >
              {PIVOT_DIMENSION_LABELS[rowDim]} \ {PIVOT_DIMENSION_LABELS[colDim]}
            </th>
            {table.cols.map((col) => (
              <th
                key={col.id}
                title={col.label}
                style={{
                  position: 'sticky',
                  top: 0,
                  zIndex: 2,
                  background: selectedCell?.colId === col.id ? 'var(--kb-accent-soft, #dbeafe)' : 'var(--kb-surface-2, #f9fafb)',
                  borderBottom: '1px solid var(--kb-line, #e5e7eb)',
                  padding: '8px 10px',
                  textAlign: 'center',
                  whiteSpace: 'nowrap',
                  fontWeight: 600,
                }}
              >
                {col.displayLabel}
              </th>
            ))}
            <th
              style={{
                position: 'sticky',
                top: 0,
                right: 0,
                zIndex: 3,
                background: 'var(--kb-surface-2, #f3f4f6)',
                borderBottom: '1px solid var(--kb-line, #e5e7eb)',
                borderLeft: '1px solid var(--kb-line, #e5e7eb)',
                padding: '8px 12px',
                textAlign: 'right',
                whiteSpace: 'nowrap',
                fontWeight: 700,
              }}
            >
              行合计
            </th>
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row) => {
            const isRowSelected = selectedCell?.rowId === row.id;
            return (
              <tr key={row.id}>
                <th
                  scope="row"
                  title={row.label}
                  style={{
                    position: 'sticky',
                    left: 0,
                    zIndex: 1,
                    background: isRowSelected ? 'var(--kb-accent-soft, #dbeafe)' : 'var(--kb-surface, #fff)',
                    borderBottom: '1px solid var(--kb-line-soft, #f3f4f6)',
                    borderRight: '1px solid var(--kb-line, #e5e7eb)',
                    padding: '7px 12px',
                    textAlign: 'left',
                    whiteSpace: 'nowrap',
                    fontWeight: 500,
                  }}
                >
                  {row.displayLabel}
                </th>
                {table.cols.map((col) => {
                  const count = table.getCell(row.id, col.id);
                  const isFocused = isRowSelected && selectedCell?.colId === col.id;
                  const tier = tierOf(count);
                  return (
                    <td
                      key={col.id}
                      data-cell={`${row.id}|${col.id}:${count}`}
                      style={{
                        borderBottom: '1px solid var(--kb-line-soft, #f3f4f6)',
                        padding: 4,
                        textAlign: 'center',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          onSelectCell({
                            rowId: row.id,
                            rowLabel: row.displayLabel,
                            colId: col.id,
                            colLabel: col.displayLabel,
                            count,
                          })
                        }
                        aria-label={`${row.displayLabel} × ${col.displayLabel}：${count}`}
                        style={{
                          minWidth: 44,
                          height: 28,
                          padding: '0 8px',
                          borderRadius: 4,
                          cursor: 'pointer',
                          border: isFocused
                            ? '2px solid var(--kb-accent, #1d4ed8)'
                            : '1px solid transparent',
                          background: heatBg(count),
                          color: count > 0 ? 'var(--kb-ink, #1B242B)' : 'var(--kb-ink-4, #9ca3af)',
                          fontVariantNumeric: 'tabular-nums',
                          fontWeight: tier === 3 ? 700 : 400,
                        }}
                      >
                        {count > 0 ? count : '—'}
                      </button>
                    </td>
                  );
                })}
                <td
                  data-row-total={`${row.id}:${row.total}`}
                  style={{
                    position: 'sticky',
                    right: 0,
                    background: 'var(--kb-surface-2, #f9fafb)',
                    borderBottom: '1px solid var(--kb-line-soft, #f3f4f6)',
                    borderLeft: '1px solid var(--kb-line, #e5e7eb)',
                    padding: '7px 12px',
                    textAlign: 'right',
                    fontWeight: 600,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {row.total}
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <th
              scope="row"
              style={{
                position: 'sticky',
                bottom: 0,
                left: 0,
                zIndex: 3,
                background: 'var(--kb-surface-2, #f3f4f6)',
                borderTop: '1px solid var(--kb-line, #d1d5db)',
                borderRight: '1px solid var(--kb-line, #e5e7eb)',
                padding: '8px 12px',
                textAlign: 'left',
                whiteSpace: 'nowrap',
                fontWeight: 700,
              }}
            >
              列合计
            </th>
            {table.cols.map((col) => (
              <td
                key={col.id}
                data-col-total={`${col.id}:${col.total}`}
                style={{
                  position: 'sticky',
                  bottom: 0,
                  zIndex: 2,
                  background: 'var(--kb-surface-2, #f3f4f6)',
                  borderTop: '1px solid var(--kb-line, #d1d5db)',
                  padding: '8px 10px',
                  textAlign: 'center',
                  fontWeight: 700,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {col.total}
              </td>
            ))}
            <td
              data-grand-total={table.grandTotal}
              style={{
                position: 'sticky',
                bottom: 0,
                right: 0,
                zIndex: 3,
                background: 'var(--kb-line, #e5e7eb)',
                borderTop: '1px solid var(--kb-line, #d1d5db)',
                borderLeft: '1px solid var(--kb-line, #d1d5db)',
                padding: '8px 12px',
                textAlign: 'right',
                fontWeight: 800,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {table.grandTotal}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
    <div
      role="group"
      aria-label="热力图例"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        flexWrap: 'wrap',
        marginTop: 8,
        fontSize: 11,
        color: 'var(--kb-ink-3, #6b7280)',
      }}
    >
      {HEAT_RANGES.map((range, i) => (
        <span key={range} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span
            aria-hidden="true"
            style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: `rgba(194, 94, 59, ${HEAT_ALPHA[i + 1]})` }}
          />
          {range}
        </span>
      ))}
    </div>
    </>
  );
}
