// webapp/src/apps/knowledge/KnowledgeOverviewPage.tsx
// 知识看板总览（/kb）：一句话结论 + 4 张 KPI + 故事线雷达 + 生长诊断 + 主体分布 + 入库趋势 + 质检趋势。
// 每块数据独立加载、独立空态：任一接口失败不拖垮整页。
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useWorkspaceContext } from '../../shared';
import { DIAGNOSTIC_LIST, type DiagnosticFlag, type GraphLineSummary, type KnowledgeGraphData } from './graphModel';
import { knowledgeApi, type QcHistorySummary } from './knowledgeApi';
import type { DailyIngestRow, IngestProgressData } from './KnowledgeOpsViews';
import { useKnowledgeShell } from './KnowledgeShell';
import { IngestLegend, IngestTrendChart, QC_STATUS, QcTrendChart, qcPercent } from './KnowledgeCharts';
import { diagnosticTiles, overviewHeadline, subjectDistribution, topStorylines } from './overviewModel';

export { qcPercent } from './KnowledgeCharts';

export interface OverviewData {
  graph: KnowledgeGraphData | null;
  progress: IngestProgressData | null;
  daily: DailyIngestRow[] | null;
  qc: QcHistorySummary | null;
}

type Section = keyof OverviewData;

const TONE_PILL: Record<string, string> = {
  info: 'kb-pill-indigo',
  ok: 'kb-pill-sage',
  muted: 'kb-pill-muted',
  warn: 'kb-pill-amber',
  accent: 'kb-pill-accent',
};

/** 一条故事线最值得被看见的那个标记（需要动作的优先） */
const FLAG_PRIORITY: DiagnosticFlag[] = ['okr_candidate', 'anchor_candidate', 'split_review', 'dirty', 'new', 'active', 'stable'];
const DIAG_BY_KEY = new Map(DIAGNOSTIC_LIST.map((d) => [d.key, d]));

const TREND_LABEL: Record<QcHistorySummary['trend'], string> = {
  improving: '在变好',
  stable: '持平',
  regressing: '在变差',
  na: '数据不足',
};

function primaryFlag(line: GraphLineSummary): DiagnosticFlag | null {
  return FLAG_PRIORITY.find((f) => line.flags.includes(f)) ?? null;
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="kb-empty">{children}</div>;
}

export function KnowledgeOverviewView({
  data,
  loading = {},
  errors = {},
  basePath = '/kb',
}: {
  data: OverviewData;
  loading?: Partial<Record<Section, boolean>>;
  errors?: Partial<Record<Section, string>>;
  basePath?: string;
}) {
  const { graph, progress, daily, qc } = data;
  const subjectNames = useMemo(() => new Map((graph?.subjects ?? []).map((s) => [s.id, s.name])), [graph]);
  const stories = useMemo(() => (graph ? topStorylines(graph.lines, 8) : []), [graph]);
  const tiles = useMemo(() => (graph ? diagnosticTiles(graph) : []), [graph]);
  const subjects = useMemo(() => (graph ? subjectDistribution(graph, 6) : []), [graph]);

  const diag = graph?.diagnostics;
  const toConfirm = (diag?.anchor_candidate ?? 0) + (diag?.okr_candidate ?? 0);
  const toClean = (diag?.dirty ?? 0) + (diag?.split_review ?? 0);
  const ingestedTotal = progress
    ? (progress.meeting?.ingested ?? 0) + (progress.document?.ingested ?? 0) + (progress.discussion?.ingested ?? 0)
    : null;
  const subjectMax = subjects.reduce((m, s) => Math.max(m, s.total), 0);
  const latestStatus = qc?.series?.length ? qc.series[qc.series.length - 1].status : null;

  const headline = graph ? overviewHeadline(graph) : loading.graph ? '正在汇总知识库…' : overviewHeadline(null);

  return (
    <div className="kb-overview">
      <header className="kb-hero">
        <div>
          <h1>知识总览</h1>
          <p className="kb-hero-sub" data-testid="kb-headline">
            {headline}
          </p>
        </div>
        {latestStatus && QC_STATUS[latestStatus] && (
          <Link to={`${basePath}/qc`} className={`kb-pill ${QC_STATUS[latestStatus].pill} kb-hero-pill`}>
            <span aria-hidden>{QC_STATUS[latestStatus].icon}</span>
            流水线{QC_STATUS[latestStatus].label}
          </Link>
        )}
      </header>

      <div className="kb-kpi-grid" role="group" aria-label="关键指标">
        <Link to={`${basePath}/storylines`} className="kb-kpi-card">
          <div className="kb-kpi-label">
            <span>故事线</span>
            <span aria-hidden>≋</span>
          </div>
          <div className="kb-kpi-value">{graph ? graph.lines.length : '—'}</div>
          <div className="kb-kpi-foot">
            {graph ? (
              <>
                活跃 {diag?.active ?? 0} · 新芽 {diag?.new ?? 0} · 归档 {diag?.archived ?? 0}
              </>
            ) : (
              errors.graph ? '图谱加载失败' : '加载中…'
            )}
          </div>
        </Link>

        <Link to={`${basePath}/ingest`} className="kb-kpi-card">
          <div className="kb-kpi-label">
            <span>已入库素材</span>
            <span aria-hidden>⇣</span>
          </div>
          <div className="kb-kpi-value">{ingestedTotal ?? '—'}</div>
          <div className="kb-kpi-foot">
            {progress ? (
              <>
                会议 {progress.meeting?.ingested ?? 0} · 文档 {progress.document?.ingested ?? 0} · 讨论{' '}
                {progress.discussion?.ingested ?? 0}
              </>
            ) : (
              errors.progress ? '入库进度加载失败' : '加载中…'
            )}
          </div>
        </Link>

        <Link to={`${basePath}/graph`} className="kb-kpi-card">
          <div className="kb-kpi-label">
            <span>等你处理</span>
            <span aria-hidden>◈</span>
          </div>
          <div className="kb-kpi-value">{graph ? toConfirm + toClean : '—'}</div>
          <div className="kb-kpi-foot">
            {graph ? (
              <>
                待确认 {toConfirm} · 待清理 {toClean}
              </>
            ) : (
              errors.graph ? '图谱加载失败' : '加载中…'
            )}
          </div>
        </Link>

        <Link to={`${basePath}/qc`} className="kb-kpi-card">
          <div className="kb-kpi-label">
            <span>流水线质检</span>
            <span aria-hidden>✦</span>
          </div>
          <div className="kb-kpi-value">{qc ? qcPercent(qc.latestOverall) : '—'}</div>
          <div className="kb-kpi-foot">
            {qc ? (
              <>
                {qc.deltaOverall != null && (
                  <span className={`kb-pill ${qc.deltaOverall >= 0 ? 'kb-pill-sage' : 'kb-pill-rose'}`}>
                    {qc.deltaOverall >= 0 ? '▲' : '▼'} {qcPercent(Math.abs(qc.deltaOverall))}
                  </span>
                )}
                <span>{TREND_LABEL[qc.trend] ?? '—'}</span>
              </>
            ) : (
              errors.qc ? '质检历史加载失败' : '加载中…'
            )}
          </div>
        </Link>
      </div>

      <div className="kb-grid-main">
        <section className="kb-panel" aria-labelledby="kb-radar-title">
          <div className="kb-panel-head">
            <h2 className="kb-panel-title" id="kb-radar-title">
              故事线雷达
            </h2>
            <Link to={`${basePath}/storylines`} className="kb-panel-link">
              全部故事线 →
            </Link>
          </div>
          {stories.length === 0 ? (
            <Empty>{errors.graph ? `图谱加载失败：${errors.graph}` : loading.graph ? '加载中…' : '还没有故事线'}</Empty>
          ) : (
            <ol className="kb-story-list">
              {stories.map((line) => {
                const flag = primaryFlag(line);
                const def = flag ? DIAG_BY_KEY.get(flag) : null;
                const names = line.subjectIds.map((id) => subjectNames.get(id) ?? id).join('、') || '未归属主体';
                const score = Math.max(0, Math.min(5, line.signal.score5));
                return (
                  <li key={line.key}>
                    <Link to={`${basePath}/storylines/${encodeURIComponent(line.key)}`} className="kb-story-row">
                      <div className="kb-story-main">
                        <div className="kb-story-title">{line.label}</div>
                        <div className="kb-story-meta">
                          {names} · {line.memberCount} 份证据
                        </div>
                      </div>
                      <div className="kb-story-side">
                        {def && <span className={`kb-pill ${TONE_PILL[def.tone] ?? 'kb-pill-muted'}`}>{def.label}</span>}
                        <span className="kb-score" title={`信号分 ${score.toFixed(1)} / 5`}>
                          <span className="kb-score-bar-track" aria-hidden>
                            <span className="kb-score-bar-fill" style={{ width: `${(score / 5) * 100}%` }} />
                          </span>
                          <span className="kb-score-num">{score.toFixed(1)}</span>
                        </span>
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        <div className="kb-side-stack">
          <section className="kb-panel" aria-labelledby="kb-diag-title">
            <div className="kb-panel-head">
              <h2 className="kb-panel-title" id="kb-diag-title">
                生长诊断
              </h2>
              <Link to={`${basePath}/graph`} className="kb-panel-link">
                图谱树 →
              </Link>
            </div>
            {tiles.length === 0 ? (
              <Empty>{errors.graph ? '图谱加载失败' : '加载中…'}</Empty>
            ) : (
              <div className="kb-diag-grid">
                {tiles.map((t) => (
                  <Link
                    key={t.key}
                    to={`${basePath}/graph?diag=${t.key}`}
                    className={`kb-diag-tile ${t.attention ? 'attention' : ''}`}
                    title={t.description}
                  >
                    <span>{t.label}</span>
                    <span className="kb-diag-num">{t.count}</span>
                  </Link>
                ))}
              </div>
            )}
          </section>

          <section className="kb-panel" aria-labelledby="kb-subject-title">
            <div className="kb-panel-head">
              <h2 className="kb-panel-title" id="kb-subject-title">
                主体分布
              </h2>
              <div className="kb-legend" aria-label="信号档图例">
                <span><i className="kb-swatch kb-tier-high" />高</span>
                <span><i className="kb-swatch kb-tier-mid" />中</span>
                <span><i className="kb-swatch kb-tier-low" />低</span>
              </div>
            </div>
            {subjects.length === 0 ? (
              <Empty>{errors.graph ? '图谱加载失败' : loading.graph ? '加载中…' : '还没有主体'}</Empty>
            ) : (
              <ul className="kb-subject-list">
                {subjects.map((s) => (
                  <li key={s.id} className={`kb-subject-row ${s.id === '__none' ? 'is-none' : ''}`}>
                    <span className="kb-subject-name" title={s.name}>
                      {s.name}
                    </span>
                    <span
                      className="kb-stack-bar"
                      style={{ width: `${subjectMax > 0 ? Math.max(6, (s.total / subjectMax) * 100) : 0}%` }}
                      title={`${s.name}：高 ${s.high} · 中 ${s.mid} · 低 ${s.low}`}
                      aria-label={`${s.name}：高信号 ${s.high} 条，中 ${s.mid} 条，低 ${s.low} 条`}
                      role="img"
                    >
                      {s.high > 0 && <span className="kb-tier-high" style={{ flexGrow: s.high }} />}
                      {s.mid > 0 && <span className="kb-tier-mid" style={{ flexGrow: s.mid }} />}
                      {s.low > 0 && <span className="kb-tier-low" style={{ flexGrow: s.low }} />}
                    </span>
                    <span className="kb-subject-total">{s.total}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>

      <div className="kb-grid-2">
        <section className="kb-panel" aria-labelledby="kb-ingest-title">
          <div className="kb-panel-head">
            <h2 className="kb-panel-title" id="kb-ingest-title">
              近 30 天入库
            </h2>
            <IngestLegend />
          </div>
          {daily && daily.length > 0 ? (
            <IngestTrendChart rows={daily} />
          ) : (
            <Empty>{errors.daily ? `入库趋势加载失败：${errors.daily}` : loading.daily ? '加载中…' : '近 30 天没有入库记录'}</Empty>
          )}
        </section>

        <QcTrendPanel qc={qc} basePath={basePath} loading={!!loading.qc} error={errors.qc} />
      </div>
    </div>
  );
}

function QcTrendPanel({
  qc,
  basePath,
  loading,
  error,
}: {
  qc: QcHistorySummary | null;
  basePath: string;
  loading: boolean;
  error?: string;
}) {
  return (
    <section className="kb-panel" aria-labelledby="kb-qc-title">
      <div className="kb-panel-head">
        <h2 className="kb-panel-title" id="kb-qc-title">
          质检走势
        </h2>
        <Link to={`${basePath}/qc`} className="kb-panel-link">
          体检卡 →
        </Link>
      </div>
      {qc && qc.series?.length ? (
        <QcTrendChart qc={qc} />
      ) : (
        <Empty>{error ? `质检历史加载失败：${error}` : loading ? '加载中…' : '还没有质检记录'}</Empty>
      )}
    </section>
  );
}

function errText(r: PromiseSettledResult<unknown>): string | undefined {
  if (r.status === 'fulfilled') return undefined;
  const e = r.reason as { message?: string } | undefined;
  return String(e?.message ?? e ?? '未知错误');
}

export function KnowledgeOverviewPage() {
  const { workspaceId } = useWorkspaceContext();
  const { basePath } = useKnowledgeShell();
  const [data, setData] = useState<OverviewData>({ graph: null, progress: null, daily: null, qc: null });
  const [loading, setLoading] = useState<Partial<Record<Section, boolean>>>({});
  const [errors, setErrors] = useState<Partial<Record<Section, string>>>({});

  useEffect(() => {
    let cancelled = false;
    setLoading({ graph: true, progress: true, daily: true, qc: true });
    setErrors({});
    Promise.allSettled([
      knowledgeApi.getGraph(),
      knowledgeApi.getIngestProgress(),
      knowledgeApi.getIngestDaily(30),
      knowledgeApi.getQcHistory(30),
    ]).then(([g, p, d, q]) => {
      if (cancelled) return;
      setData({
        graph: g.status === 'fulfilled' ? g.value.data : null,
        progress: p.status === 'fulfilled' ? p.value : null,
        daily: d.status === 'fulfilled' ? d.value : null,
        qc: q.status === 'fulfilled' ? q.value.history : null,
      });
      setErrors({ graph: errText(g), progress: errText(p), daily: errText(d), qc: errText(q) });
      setLoading({});
    });
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  return <KnowledgeOverviewView data={data} loading={loading} errors={errors} basePath={basePath} />;
}
