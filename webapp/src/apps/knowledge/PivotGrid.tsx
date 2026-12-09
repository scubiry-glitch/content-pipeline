import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import type { PivotCount } from './knowledgeApi';

export interface AxisItem {
  id: string;
  label: string;
  prefix?: string;
  href?: string;
  title?: string;
}
export interface GridData {
  rows: AxisItem[];
  cols: AxisItem[];
  cells: PivotCount[];
}
export interface AxisFilters {
  row: string;
  col: string;
}

/** 热力三档底色透明度（下标 = tierOf 返回值，0 为空格） */
export const HEAT_ALPHA = [0, 0.07, 0.16, 0.28] as const;
/** 图例区间文案，与 1..3 档一一对应 */
export const HEAT_RANGES = ['1–4', '5–9', '10+'] as const;

/** 热力分档：0 = 空格，1 = 1–4，2 = 5–9，3 = 10+ */
export function tierOf(count: number): 0 | 1 | 2 | 3 {
  if (!(count > 0)) return 0;
  if (count >= 10) return 3;
  if (count >= 5) return 2;
  return 1;
}

export function visibleGrid(data: GridData, filter: AxisFilters, hideZero: boolean) {
  function matches(items: AxisItem[], text: string) {
    const q = text.trim().toLocaleLowerCase();
    return items.filter((v) => [v.prefix, v.label].join(' ').toLocaleLowerCase().includes(q));
  }
  let rows = matches(data.rows, filter.row);
  let cols = matches(data.cols, filter.col);
  const rowTotals = new Map(rows.map((v) => [v.id, 0]));
  const colTotals = new Map(cols.map((v) => [v.id, 0]));
  const counts = new Map<string, Map<string, number>>();
  let total = 0,
    max = 0;
  for (const { row, col, count } of data.cells) {
    if (!count || !rowTotals.has(row) || !colTotals.has(col)) continue;
    const line = counts.get(row) ?? new Map<string, number>();
    line.set(col, count);
    counts.set(row, line);
    rowTotals.set(row, rowTotals.get(row)! + count);
    colTotals.set(col, colTotals.get(col)! + count);
    total += count;
    max = Math.max(max, count);
  }
  if (hideZero) {
    rows = rows.filter((v) => rowTotals.get(v.id)! > 0);
    cols = cols.filter((v) => colTotals.get(v.id)! > 0);
  }
  return { rows, cols, counts, rowTotals, colTotals, max, total };
}

function AxisLabel({ item }: { item: AxisItem }) {
  return (
    <span title={item.title}>
      {item.prefix && <small>{item.prefix} › </small>}
      {item.href ? <Link to={item.href}>{item.label} ↗</Link> : item.label}
    </span>
  );
}

export function PivotGrid({
  data,
  rowLabel,
  colLabel,
  filters,
  hideZero,
  focusRow,
  focusCol,
  cellHint,
  onPick,
}: {
  data: GridData;
  rowLabel: string;
  colLabel: string;
  filters: AxisFilters;
  hideZero: boolean;
  focusRow?: string | null;
  focusCol?: string | null;
  /** 机制说明收进格子 title，悬停格子可见 */
  cellHint?: string;
  onPick?: (row: string, col: string) => void;
}) {
  const view = useMemo(() => visibleGrid(data, filters, hideZero), [data, filters, hideZero]);
  if (!view.rows.length || !view.cols.length) return <p role="status">当前条件下没有可显示的行列。</p>;
  return (
    <>
    <div className="pivot-scroll" tabIndex={0} aria-label="透视表滚动区域">
      <table aria-label={rowLabel + ' × ' + colLabel}>
        <thead>
          <tr>
            <th scope="col">
              {rowLabel} / {colLabel}
            </th>
            {view.cols.map((c) => (
              <th scope="col" key={c.id} data-focused={c.id === focusCol || undefined}>
                <AxisLabel item={c} />
              </th>
            ))}
            <th scope="col">合计</th>
          </tr>
        </thead>
        <tbody>
          {view.rows.map((r) => (
            <tr key={r.id}>
              <th scope="row" data-focused={r.id === focusRow || undefined}>
                <AxisLabel item={r} />
              </th>
              {view.cols.map((c) => {
                const count = view.counts.get(r.id)?.get(c.id) ?? 0;
                const tier = tierOf(count);
                return (
                  <td
                    key={c.id}
                    title={cellHint}
                    data-focused={(r.id === focusRow && c.id === focusCol) || undefined}
                    style={tier ? { backgroundColor: `rgba(194, 94, 59, ${HEAT_ALPHA[tier]})` } : undefined}
                  >
                    {tier === 0 ? (
                      <span style={{ color: 'var(--kb-ink-4, #9ca3af)' }}>—</span>
                    ) : onPick ? (
                      <button
                        type="button"
                        aria-label={`${r.label} × ${c.label}：${count} 份`}
                        onClick={() => onPick(r.id, c.id)}
                        style={{ fontWeight: tier === 3 ? 700 : 400 }}
                      >
                        {count}
                      </button>
                    ) : (
                      <span style={{ fontWeight: tier === 3 ? 700 : 400 }}>{count}</span>
                    )}
                  </td>
                );
              })}
              <td className="pivot-total">{view.rowTotals.get(r.id)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">合计</th>
            {view.cols.map((c) => (
              <td key={c.id}>{view.colTotals.get(c.id)}</td>
            ))}
            <td>{view.total}</td>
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
