// /kb 按信号分展示重点故事线，需复核的来源和异常独立提示。
import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, ChevronDown, ChevronRight, CircleAlert, GitBranch, ChartNoAxesCombined } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useWorkspaceContext } from '../../shared';
import { overviewMounted } from '../../components/moduleRecovery';
import { ContentSkeleton } from '../../shared/LoadingFrame';
import { useViewCache } from '../../shared/viewCache';
import { DIAGNOSTIC_BY_KEY, type DiagnosticFlag } from './graphModel';
import { knowledgeApi, type QcHistorySummary, type QcSnapshot } from './knowledgeApi';
import type { DailyIngestRow, IngestProgressData } from './KnowledgeOpsViews';
import { useKnowledgeShell } from './KnowledgeShell';
import { IngestLegend, IngestTrendChart, QC_STATUS, QcTrendChart, qcPercent, qcScoreChange } from './KnowledgeCharts';
import { diagnosticTiles, overviewHeadline, type KnowledgeOverview } from './overviewModel';
import './knowledge-overview.css';

export { qcPercent } from './KnowledgeCharts';

export interface OverviewData {
  graph: KnowledgeOverview | null;
  progress: IngestProgressData | null;
  daily?: DailyIngestRow[] | null;
  qc: QcSnapshot | null;
  qcHistory?: QcHistorySummary | null;
  hasIngestFailures?: boolean | null;
}

type Section = keyof OverviewData;

const TONE_PILL = {
  info: 'kb-pill-indigo',
  ok: 'kb-pill-sage',
  muted: 'kb-pill-muted',
  warn: 'kb-pill-amber',
  accent: 'kb-pill-accent',
};

const FLAG_PRIORITY: DiagnosticFlag[] = ['dirty', 'split_review', 'okr_candidate', 'anchor_candidate', 'new', 'active', 'stable'];
const ACTION_LABEL: Partial<Record<DiagnosticFlag, string>> = {
  dirty: '核对归属',
  split_review: '复核相似故事线',
  anchor_candidate: '查看强候选',
  okr_candidate: '查看 OKR 候选',
};

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="kb-empty">{children}</div>;
}

export function KnowledgeOverviewView({
  data,
  loading = {},
  errors = {},
  basePath = '/kb',
  onRetry,
  onExpandTrends,
}: {
  data: OverviewData;
  loading?: Partial<Record<Section, boolean>>;
  errors?: Partial<Record<Section, string>>;
  basePath?: string;
  onRetry?: () => void;
  onExpandTrends?: () => void;
}) {
  const { graph, progress, daily, qc, qcHistory, hasIngestFailures } = data;
  const stories = graph?.highlights ?? [];
  const subjects = graph?.subjects ?? [];
  const tiles = useMemo(() => (graph ? diagnosticTiles(graph) : []), [graph]);
  const subjectMax = subjects.reduce((m, s) => Math.max(m, s.total), 0);
  const ingestedTotal = progress
    ? (progress.meeting?.ingested ?? 0) + (progress.document?.ingested ?? 0) + (progress.discussion?.ingested ?? 0)
    : null;

  const latest = qc?.latest;
  const status = latest?.status;
  const qcIssue = status === 'fail' || status === 'warn';
  const attention = tiles.filter(t => t.attention);
  // 一条故事线可能命中多个诊断。待复核来源又按来源去重，各自列出不求和。
  const needsReview = !!graph?.reviewCount || attention.length > 0 || hasIngestFailures || qcIssue;
  const failed = Object.values(errors).some(Boolean);
  const pending = Object.values(loading).some(Boolean);
  const clear = !pending && !needsReview && !failed && graph && progress &&
    hasIngestFailures === false && status === 'ok' && latest.overall != null;

  return (
    <div className="kb-overview">
      <header className="kb-overview-head">
        <h1>知识总览</h1>
        {!!graph?.lineCount && <p data-testid="kb-headline">{overviewHeadline(graph)}</p>}
      </header>

      {needsReview && (
        <aside aria-labelledby="kb-attention-title" className="kb-overview-alert">
          <h2 id="kb-attention-title"><CircleAlert size={17} aria-hidden />需要关注</h2>
          <div className="kb-overview-actions">
            {hasIngestFailures && <Link to={`${basePath}/ingest`}>查看入库失败项<ChevronRight size={15} aria-hidden /></Link>}
            {qcIssue && <Link to={`${basePath}/qc`}>质检{QC_STATUS[status].label}<ChevronRight size={15} aria-hidden /></Link>}
            {attention.map(t => (
              <Link key={t.key} to={`${basePath}/graph?diag=${t.key}`} title={t.description}>
                {ACTION_LABEL[t.key] ?? t.label} · {t.count} 条<ChevronRight size={15} aria-hidden />
              </Link>
            ))}
            {!!graph?.reviewCount && <span>{graph.reviewCount} 份来源待复核</span>}
          </div>
        </aside>
      )}
      {failed && (
        <div role="alert" className="kb-overview-warning">
          <span>{errors.hasIngestFailures ? '暂时无法核实入库失败项。' : '部分数据加载失败。'}</span>
          {onRetry && <button type="button" onClick={onRetry}>重试</button>}
        </div>
      )}

      <div className="kb-overview-main">
        <section aria-labelledby="kb-focus-title">
          <div className="kb-overview-row">
            <h2 id="kb-focus-title" className="kb-panel-title">重点故事线</h2>
            <Link to={`${basePath}/storylines`} className="kb-panel-link">全部故事线 <ArrowRight size={15} aria-hidden /></Link>
          </div>
          {stories.length ? (
            <>
              <p className="kb-overview-order">按信号分排序 · 满分 5 分</p>
              <ol className="kb-overview-stories mf-fade-in">
                {stories.map((line) => {
                  const flag = FLAG_PRIORITY.find(f => line.flags.includes(f));
                  const def = flag && DIAGNOSTIC_BY_KEY[flag];
                  const names = line.subjectNames.join('、') || '未归属主体';
                  const score = Math.max(0, Math.min(5, line.score5)).toFixed(1);
                  return (
                    <li key={line.key}>
                      <Link to={`${basePath}/storylines/${encodeURIComponent(line.key)}`} className="kb-overview-story">
                        <span className="kb-overview-score" aria-label={`信号分 ${score} 分`}>{score}</span>
                        <span className="kb-overview-line">
                          <strong>{line.label}</strong>
                          <span className="kb-overview-meta">
                            <span title={names}>{names}</span>
                            <span>· {line.memberCount} 份证据</span>
                          </span>
                        </span>
                        {def && <span className={`kb-pill ${TONE_PILL[def.tone]}`}>{flag === 'dirty' ? '归属待核对' : def.label}</span>}
                        <ChevronRight size={16} aria-hidden />
                      </Link>
                    </li>
                  );
                })}
              </ol>
            </>
          ) : loading.graph && !errors.graph ? (
            <ContentSkeleton variant="list" rows={5} label="故事线加载中…" />
          ) : (
            <Empty>
              {errors.graph ? '图谱加载失败' : graph?.lineCount ? (
                <>故事线均已归档。<Link to={`${basePath}/graph?diag=archived`}>查看已归档故事线</Link></>
              ) : (
                <>还没有故事线。<Link to={`${basePath}/ingest`}>查看入库进度</Link></>
              )}
            </Empty>
          )}
        </section>

        <section aria-labelledby="kb-health-title" className="kb-overview-health">
          <div className="kb-overview-row">
            <h2 className="kb-panel-title" id="kb-health-title">知识库状态</h2>
            {clear && <span className="kb-pill kb-pill-sage">暂无待处理项</span>}
            {pending && <span role="status">更新中…</span>}
          </div>
          <Link to={`${basePath}/ingest`} className="kb-overview-health-link">
            <div>
              {ingestedTotal != null ? <>已入库 <strong>{ingestedTotal}</strong> 份</> : errors.progress ? '入库进度加载失败' : '入库进度加载中…'}
              {progress && <small>会议 {progress.meeting?.ingested ?? 0} · 文档 {progress.document?.ingested ?? 0} · 讨论 {progress.discussion?.ingested ?? 0}</small>}
            </div>
            <ChevronRight size={16} aria-hidden />
          </Link>
          <Link to={`${basePath}/qc`} className="kb-overview-health-link">
            <div>
              {status && QC_STATUS[status] ? (
                <>
                  质检{QC_STATUS[status].label} {latest.overall != null && <strong>{qcPercent(latest.overall)}</strong>}
                  <small>
                    {latest.day}
                    {latest.overall != null && qc?.deltaOverall != null && <> · 较上次 {qcScoreChange(qc.deltaOverall)}</>}
                  </small>
                </>
              ) : errors.qc ? '质检历史加载失败' : loading.qc ? '质检加载中…' : status ? '暂无有效质检分数' : '还没有质检记录'}
            </div>
            <ChevronRight size={16} aria-hidden />
          </Link>
        </section>
      </div>

      <details className="kb-overview-more">
        <summary><GitBranch size={17} aria-hidden />图谱诊断与主体分布<ChevronDown size={16} aria-hidden /></summary>
        <div className="kb-grid-2">
          <section className="kb-panel" aria-labelledby="kb-diag-title">
            <div className="kb-panel-head">
              <h2 className="kb-panel-title" id="kb-diag-title">
                图谱诊断
              </h2>
              <Link to={`${basePath}/graph?section=index`} className="kb-panel-link">
                图谱树 →
              </Link>
            </div>
            {tiles.length === 0 ? (
              !errors.graph && loading.graph ? (
                <ContentSkeleton variant="list" rows={3} label="加载中…" />
              ) : (
                <Empty>{errors.graph ? '图谱加载失败' : '加载中…'}</Empty>
              )
            ) : (
              <div className="kb-diag-grid">
                {tiles.map((t) => (
                  <Link
                    key={t.key}
                    to={`${basePath}/graph?diag=${t.key}`}
                    className={`kb-diag-tile ${t.attention ? 'attention' : ''}`}
                    title={t.description}
                  >
                    <span>{t.key === 'dirty' ? '归属待核对' : t.label}</span>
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
              !errors.graph && loading.graph ? (
                <ContentSkeleton variant="list" rows={3} label="加载中…" />
              ) : (
                <Empty>{errors.graph ? '图谱加载失败' : '还没有主体'}</Empty>
              )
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
      </details>
      <details className="kb-overview-more" onToggle={event => {
        if (event.currentTarget.open) onExpandTrends?.();
      }}>
        <summary><ChartNoAxesCombined size={17} aria-hidden />入库与质检趋势<ChevronDown size={16} aria-hidden /></summary>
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
            ) : !errors.daily && loading.daily ? (
              <ContentSkeleton variant="list" rows={3} label="加载中…" />
            ) : (
              <Empty>{errors.daily ? '入库趋势加载失败' : '近 30 天没有入库记录'}</Empty>
            )}
          </section>

          <QcTrendPanel qc={qcHistory} basePath={basePath} loading={!!loading.qcHistory} error={errors.qcHistory} />
        </div>
      </details>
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
          质检详情 →
        </Link>
      </div>
      {qc && qc.series?.length ? (
        <QcTrendChart qc={qc} />
      ) : !error && loading ? (
        <ContentSkeleton variant="list" rows={3} label="加载中…" />
      ) : (
        <Empty>{error ? '质检历史加载失败' : '还没有质检记录'}</Empty>
      )}
    </section>
  );
}

const REQUESTS = {
  graph: (signal: AbortSignal) => knowledgeApi.getOverview(signal).then(result => result.data),
  qc: (signal: AbortSignal) => knowledgeApi.getQcSnapshot(signal).then(result => result.data),
  daily: (signal: AbortSignal) => knowledgeApi.getIngestDaily(30, signal),
  qcHistory: (signal: AbortSignal) => knowledgeApi.getQcHistory(30, signal).then(result => result.history),
  // 失败清单按页获取，不提供总数。只检查是否有待处理的失败项。
  hasIngestFailures: (signal: AbortSignal) => knowledgeApi.getIngestFailures(1, 0, signal).then(items => items.length > 0),
};

function useSection<T>(read: (signal: AbortSignal) => Promise<T>, enabled = true, cacheKey?: string) {
  const cache = useViewCache();
  const [value, setValue] = useState<T | null>(() => {
    if (!enabled || !cacheKey) return null;
    return cache?.get<T>(cacheKey)?.data ?? null;
  });
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const hit = attempt === 0 && cacheKey ? cache?.get<T>(cacheKey)?.data ?? null : null;
    if (hit !== null) {
      setValue(hit);
      setFailed(false);
    }
    const controller = new AbortController();
    const { signal } = controller;
    read(signal).then(
      result => {
        if (signal.aborted) return;
        if (cacheKey) cache?.set(cacheKey, result);
        setValue(result);
        setFailed(false);
      },
      () => {
        if (!signal.aborted && hit === null) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [read, enabled, attempt, cache, cacheKey]);
  return {
    value, failed, loading: enabled && !failed && value === null,
    retry: () => { setFailed(false); setAttempt(n => n + 1); },
  };
}

function WorkspaceOverview({ basePath }: { basePath: string }) {
  const [showTrends, setShowTrends] = useState(false);
  const sections = {
    graph: useSection(REQUESTS.graph, true, 'kb:overview:graph'),
    progress: useSection(knowledgeApi.getIngestProgress, true, 'kb:overview:progress'),
    qc: useSection(REQUESTS.qc, true, 'kb:overview:qc'),
    hasIngestFailures: useSection(REQUESTS.hasIngestFailures, true, 'kb:overview:failures'),
    daily: useSection(REQUESTS.daily, showTrends, 'kb:overview:daily'),
    qcHistory: useSection(REQUESTS.qcHistory, showTrends, 'kb:overview:qcHistory'),
  };
  const loading: Partial<Record<Section, boolean>> = {};
  const errors: Partial<Record<Section, string>> = {};
  for (const key of Object.keys(sections) as Section[]) {
    loading[key] = sections[key].loading;
    if (sections[key].failed) errors[key] = '加载失败';
  }
  const data = {
    graph: sections.graph.value, progress: sections.progress.value, qc: sections.qc.value,
    hasIngestFailures: sections.hasIngestFailures.value, daily: sections.daily.value, qcHistory: sections.qcHistory.value,
  };
  return (
    <KnowledgeOverviewView data={data} loading={loading} errors={errors} basePath={basePath}
      onExpandTrends={() => setShowTrends(true)}
      onRetry={() => Object.values(sections).forEach(section => { if (section.failed) section.retry(); })} />
  );
}

export function KnowledgeOverviewPage() {
  useEffect(overviewMounted, []);
  const { workspaceId, loading } = useWorkspaceContext();
  const { basePath } = useKnowledgeShell();
  if (!workspaceId) return <p role="status">{loading ? '工作区加载中…' : '请选择工作区。'}</p>;
  return <WorkspaceOverview key={workspaceId} basePath={basePath} />;
}
