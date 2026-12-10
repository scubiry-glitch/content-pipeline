// ADR-006 P6.5：文档归档链路监控（/kb/runs）。原件同步 → 本机抽取 → 自动发布 → 文档分析，四段状态与告警。
// 接口只给超级管理员；其他人看不到这一节。
import { useCallback, useEffect, useState } from 'react';
import { knowledgeRequest } from './knowledgeApi';

interface Alert {
  level: 'error' | 'warn';
  stage: 'sync' | 'ingest' | 'publish' | 'enrich';
  message: string;
}
export interface ArchiveStatus {
  generatedAt: string;
  settings: {
    revision: number;
    autoPublish: { enabled: boolean; minSignalTier: string };
    enrichment: { enabled: boolean; dailyAt: string; maxPerRun: number };
    ingestIntervalMinutes: number;
    holds: number;
  };
  sync: {
    logUpdatedAt: string | null;
    sources: { domain: string; channel: string; sourceFiles: number; published: number; downloaded: number }[];
  };
  jobs: { label: string; stage: string; name: string; loaded: boolean; running: boolean; lastExitStatus: number | null }[];
  records: {
    domain: string;
    total: number;
    extracted: number;
    extractFailed: number;
    new24h: number;
    new7d: number;
    enriched: number;
    enrichBacklog: number;
    latestSeen: string | null;
    latestEnriched: string | null;
  }[];
  runs: {
    mode: 'local' | 'enrich';
    status: string;
    startedAt: string | null;
    scanned: number;
    inserted: number;
    extracted: number;
    failed: number;
    errors: { documentId?: string; path?: string; error: string }[];
  }[];
  failures24h: { mode: string; n: number }[];
  publish: {
    domain: string;
    workspace: string;
    workspaceExists: boolean;
    lastRun: { status: string; startedAt: string | null; counts: Record<string, number> } | null;
    unpublished: number | null;
    pendingRefresh: number | null;
  }[];
  alerts: Alert[];
}

const STAGES: { key: Alert['stage']; title: string }[] = [
  { key: 'sync', title: '① 原件同步' },
  { key: 'ingest', title: '② 本机抽取' },
  { key: 'publish', title: '③ 自动发布' },
  { key: 'enrich', title: '④ 文档分析' },
];

export function ago(isoTime: string | null | undefined, now = Date.now()) {
  if (!isoTime) return '从未';
  const min = Math.round((now - new Date(isoTime).getTime()) / 60_000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  if (min < 48 * 60) return `${Math.round(min / 60)} 小时前`;
  return `${Math.round(min / 1440)} 天前`;
}

const card: React.CSSProperties = {
  border: '1px solid var(--kb-line, #e5e7eb)',
  borderRadius: 8,
  padding: 12,
  background: 'var(--kb-surface, #fff)',
  minWidth: 0,
};
const small: React.CSSProperties = { fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' };
const row: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 13, padding: '2px 0' };

function Line({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div style={row}>
      <span style={{ color: 'var(--kb-ink-2, #4b5563)' }}>{k}</span>
      <span style={{ fontVariantNumeric: 'tabular-nums', textAlign: 'right' }}>{v}</span>
    </div>
  );
}

function StageCard({ stage, status }: { stage: (typeof STAGES)[number]; status: ArchiveStatus }) {
  const alerts = status.alerts.filter((a) => a.stage === stage.key);
  const level = alerts.some((a) => a.level === 'error') ? 'error' : alerts.length ? 'warn' : 'ok';
  const color = { ok: 'var(--kb-green, #15803d)', warn: 'var(--kb-amber, #b45309)', error: 'var(--kb-rose, #b91c1c)' }[level];
  const job = status.jobs.find((j) => j.stage === stage.key);
  const local = status.runs.find((r) => r.mode === 'local');
  const enrich = status.runs.find((r) => r.mode === 'enrich');
  const sum = (f: (r: ArchiveStatus['records'][number]) => number) => status.records.reduce((n, r) => n + f(r), 0);
  return (
    <section style={{ ...card, borderTop: `3px solid ${color}` }} aria-label={stage.title}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
        <h3 style={{ fontSize: 14, margin: 0 }}>{stage.title}</h3>
        <span style={{ fontSize: 12, color }}>{level === 'ok' ? '正常' : level === 'warn' ? '注意' : '异常'}</span>
      </div>
      {stage.key === 'sync' && (
        <>
          <Line k="最近一次" v={ago(status.sync.logUpdatedAt)} />
          {status.sync.sources.map((s) => (
            <Line key={s.domain + s.channel} k={`${s.domain} / ${s.channel}`} v={`${s.sourceFiles} 份`} />
          ))}
        </>
      )}
      {stage.key === 'ingest' && (
        <>
          <Line k="最近一次" v={ago(local?.startedAt)} />
          <Line k="上次新增 / 失败" v={`${local?.inserted ?? 0} / ${local?.failed ?? 0}`} />
          <Line k="近 24 小时 / 7 天新增" v={`${sum((r) => r.new24h)} / ${sum((r) => r.new7d)}`} />
          <Line k="抽取失败累计" v={sum((r) => r.extractFailed)} />
          <Line k="间隔" v={`${status.settings.ingestIntervalMinutes} 分钟`} />
        </>
      )}
      {stage.key === 'publish' && (
        <>
          <Line k="开关" v={status.settings.autoPublish.enabled ? `开（门槛 ${status.settings.autoPublish.minSignalTier}）` : '关'} />
          {status.publish.map((p) => (
            <div key={p.domain} style={{ borderTop: '1px dashed var(--kb-line, #e5e7eb)', marginTop: 4, paddingTop: 4 }}>
              <Line k={`${p.domain} → ${p.workspace}`} v={ago(p.lastRun?.startedAt)} />
              {p.lastRun && (
                <div style={small}>
                  上次 新增 {p.lastRun.counts.created ?? 0} · 刷新 {p.lastRun.counts.refreshed ?? 0} · 暂缓 {p.lastRun.counts.held ?? 0}
                  {p.lastRun.counts.failed ? ` · 失败 ${p.lastRun.counts.failed}` : ''}
                </div>
              )}
              <div style={small}>
                未发布 {p.unpublished ?? '—'} · 待同步更新 {p.pendingRefresh ?? '—'}
              </div>
            </div>
          ))}
        </>
      )}
      {stage.key === 'enrich' && (
        <>
          <Line k="开关" v={status.settings.enrichment.enabled ? `开（每天 ${status.settings.enrichment.dailyAt}，最多 ${status.settings.enrichment.maxPerRun} 份）` : '关'} />
          <Line k="最近一次" v={ago(enrich?.startedAt)} />
          <Line k="上次成功 / 失败" v={`${enrich?.extracted ?? 0} / ${enrich?.failed ?? 0}`} />
          <Line k="已分析 / 待分析" v={`${sum((r) => r.enriched)} / ${sum((r) => r.enrichBacklog)}`} />
        </>
      )}
      {job && (
        <div style={{ ...small, marginTop: 6 }}>
          定时任务：{!job.loaded ? '未加载' : job.running ? '运行中' : `空闲，上次退出码 ${job.lastExitStatus ?? '—'}`}
        </div>
      )}
      {stage.key === 'enrich' && <div style={{ ...small, marginTop: 6 }}>定时任务：T3 调度线程「会议纪要内容质量 QC」每日触发</div>}
      {alerts.map((a, i) => (
        <div key={i} role={a.level === 'error' ? 'alert' : undefined} style={{ fontSize: 12, marginTop: 6, color: a.level === 'error' ? 'var(--kb-rose, #b91c1c)' : 'var(--kb-amber, #b45309)' }}>
          {a.message}
        </div>
      ))}
    </section>
  );
}

export function ArchiveChainView({ status }: { status: ArchiveStatus }) {
  const errors = status.alerts.filter((a) => a.level === 'error').length;
  return (
    <div>
      <p style={{ ...small, margin: '0 0 10px' }}>
        {status.alerts.length === 0 ? '四段都正常。' : `${errors} 项异常，${status.alerts.length - errors} 项需注意。`}
        {' '}知识库共 {status.records.reduce((n, r) => n + r.total, 0)} 份归档原始记录，暂缓名单 {status.settings.holds} 份。数据时间 {new Date(status.generatedAt).toLocaleString()}。
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
        {STAGES.map((s) => (
          <StageCard key={s.key} stage={s} status={status} />
        ))}
      </div>
    </div>
  );
}

export function ArchiveChainSection() {
  const [status, setStatus] = useState<ArchiveStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    knowledgeRequest<ArchiveStatus>('/knowledge/archive/status', 'GET', controller.signal)
      .then((s) => !controller.signal.aborted && setStatus(s))
      .catch((e) => !controller.signal.aborted && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => !controller.signal.aborted && setLoading(false));
    return () => controller.abort();
  }, []);
  useEffect(() => load(), [load]);
  return (
    <div style={{ marginTop: 18 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <h2 style={{ fontSize: 16, margin: 0, color: 'var(--kb-ink, #111827)' }}>文档归档链路</h2>
        <button type="button" onClick={load} disabled={loading} style={{ fontSize: 12 }}>
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>
      {error && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', fontSize: 13 }}>加载失败：{error}</div>}
      {status && <ArchiveChainView status={status} />}
    </div>
  );
}
