// webapp/src/apps/knowledge/KnowledgeCharts.tsx
// 知识看板 /kb 共用图表：近 N 天入库堆叠柱、质检总分走势。总览页、入库进度页、体检卡页共用。
// 依赖 knowledge-studio.css 里的 --kb-* 主题变量，只在 KnowledgeShell 内渲染。
import { useMemo, useState } from 'react';
import type { QcHistorySummary } from './knowledgeApi';
import type { DailyIngestRow } from './KnowledgeOpsViews';
import { ingestTotals, sparkPath } from './overviewModel';

export const INGEST_SERIES = [
  { key: 'meeting', label: '会议' },
  { key: 'document', label: '文档' },
  { key: 'discussion', label: '讨论' },
] as const;

export const QC_STATUS: Record<string, { icon: string; label: string; pill: string }> = {
  ok: { icon: '✓', label: '正常', pill: 'kb-pill-sage' },
  warn: { icon: '!', label: '预警', pill: 'kb-pill-amber' },
  fail: { icon: '✕', label: '失败', pill: 'kb-pill-rose' },
};

// 历史接口给出百分制得分之差，不能再套用比例格式化。
export function qcScoreChange(delta: number | null | undefined): string {
  if (delta == null || !Number.isFinite(delta)) return '—';
  return delta === 0 ? '持平' : `${delta > 0 ? '+' : ''}${delta} 分`;
}

/** QC 总分统一显示为百分比（接口给 0–1；若已是 0–100 则原样） */
export function qcPercent(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${Math.round(v <= 1 ? v * 100 : v)}%`;
}

export function shortDay(day: string): string {
  return day.length >= 10 ? `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}` : day;
}

export function IngestLegend() {
  return (
    <div className="kb-legend" aria-label="来源图例">
      {INGEST_SERIES.map((s) => (
        <span key={s.key}>
          <i className={`kb-swatch kb-series-${s.key}`} />
          {s.label}
        </span>
      ))}
    </div>
  );
}

/** 每日入库堆叠柱：悬停 / 键盘聚焦看当天明细，下方可展开数据表。无数据时返回 null，由调用方给空态。 */
export function IngestTrendChart({ rows, height }: { rows: readonly DailyIngestRow[]; height?: number }) {
  const ingest = useMemo(() => ingestTotals(rows), [rows]);
  if (ingest.days.length === 0) return null;
  return (
    <div className="kb-ingest-chart">
      <div className="kb-chart-caption">
        合计 <strong>{ingest.total}</strong> 份 · 单日峰值 {ingest.peak}
      </div>
      <div
        className="kb-ingest-bars"
        style={height ? { height } : undefined}
        role="img"
        aria-label={`近 ${ingest.days.length} 天入库 ${ingest.total} 份`}
      >
        {ingest.days.map((d) => (
          <div key={d.day} className="kb-ingest-col" tabIndex={0}>
            <div className="kb-ingest-stack" style={{ height: `${ingest.peak > 0 ? (d.total / ingest.peak) * 100 : 0}%` }}>
              {INGEST_SERIES.map((s) =>
                d[s.key] > 0 ? <span key={s.key} className={`kb-series-${s.key}`} style={{ flexGrow: d[s.key] }} /> : null,
              )}
            </div>
            <div className="kb-tip" role="tooltip">
              <strong>{shortDay(d.day)}</strong>
              {INGEST_SERIES.map((s) => (
                <span key={s.key}>
                  <i className={`kb-swatch kb-series-${s.key}`} />
                  {s.label} {d[s.key]}
                </span>
              ))}
              <span>合计 {d.total}</span>
            </div>
          </div>
        ))}
      </div>
      <div className="kb-axis-row">
        <span>{shortDay(ingest.days[0].day)}</span>
        <span>{shortDay(ingest.days[ingest.days.length - 1].day)}</span>
      </div>
      <details className="kb-data-table">
        <summary>查看数据表</summary>
        <table>
          <thead>
            <tr>
              <th>日期</th>
              {INGEST_SERIES.map((s) => (
                <th key={s.key}>{s.label}</th>
              ))}
              <th>合计</th>
            </tr>
          </thead>
          <tbody>
            {[...ingest.days].reverse().map((d) => (
              <tr key={d.day}>
                <td>{d.day}</td>
                {INGEST_SERIES.map((s) => (
                  <td key={s.key}>{d[s.key]}</td>
                ))}
                <td>{d.total}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

const SPARK_W = 320;
const SPARK_H = 72;

/** 质检总分走势：十字线 + 悬停读数，下方正常 / 预警 / 失败天数。无数据时返回 null。 */
export function QcTrendChart({ qc, height }: { qc: QcHistorySummary; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const series = qc.series ?? [];
  if (series.length === 0) return null;
  const values = series.map((p) => (p.overall == null ? null : p.overall));
  const path = sparkPath(values, SPARK_W, SPARK_H);
  const nums = values.filter((v): v is number => v != null);
  const min = nums.length ? Math.min(...nums) : 0;
  const max = nums.length ? Math.max(...nums) : 0;
  const span = series.length - 1 || 1;
  const yOf = (v: number) => (max === min ? SPARK_H / 2 : SPARK_H - ((v - min) / (max - min)) * SPARK_H);
  const hovered = hover != null ? series[hover] : null;

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width === 0) return;
    const idx = Math.round(((e.clientX - rect.left) / rect.width) * span);
    setHover(Math.max(0, Math.min(series.length - 1, idx)));
  };

  return (
    <div className="kb-qc-chart">
      <div className="kb-chart-caption">
        {hovered ? (
          <>
            {shortDay(hovered.day)} · 总分 <strong>{qcPercent(hovered.overall)}</strong>
            {QC_STATUS[hovered.status] && (
              <span className={`kb-pill ${QC_STATUS[hovered.status].pill}`}>
                {QC_STATUS[hovered.status].icon} {QC_STATUS[hovered.status].label}
              </span>
            )}
          </>
        ) : (
          <>
            最新 <strong>{qcPercent(qc.latestOverall)}</strong> · 区间 {qcPercent(min)}–{qcPercent(max)}
          </>
        )}
      </div>
      {path ? (
        <svg
          className="kb-spark"
          style={height ? { height } : undefined}
          viewBox={`-4 -6 ${SPARK_W + 8} ${SPARK_H + 12}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`近 ${series.length} 天质检总分走势，最新 ${qcPercent(qc.latestOverall)}`}
          onMouseMove={onMove}
          onMouseLeave={() => setHover(null)}
        >
          <path d={path} className="kb-spark-line" vectorEffect="non-scaling-stroke" />
          {hovered && hovered.overall != null && (
            <>
              <line
                x1={(hover! / span) * SPARK_W}
                x2={(hover! / span) * SPARK_W}
                y1={-6}
                y2={SPARK_H + 6}
                className="kb-spark-cross"
                vectorEffect="non-scaling-stroke"
              />
              <circle cx={(hover! / span) * SPARK_W} cy={yOf(hovered.overall)} r={4} className="kb-spark-dot" />
            </>
          )}
        </svg>
      ) : (
        <div className="kb-empty">只有 1 天数据，暂不成线</div>
      )}
      <div className="kb-axis-row">
        <span>{shortDay(series[0].day)}</span>
        <span>{shortDay(series[series.length - 1].day)}</span>
      </div>
      <div className="kb-qc-days">
        <span className="kb-pill kb-pill-sage">✓ 正常 {qc.okDays} 天</span>
        <span className="kb-pill kb-pill-amber">! 预警 {qc.warnDays} 天</span>
        <span className="kb-pill kb-pill-rose">✕ 失败 {qc.failDays} 天</span>
      </div>
    </div>
  );
}
