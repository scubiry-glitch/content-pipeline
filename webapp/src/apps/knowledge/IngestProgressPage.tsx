import { useEffect, useState } from 'react';
import { useKnowledgeShell } from './KnowledgeShell';
import { useWorkspaceContext } from '../../shared';
import { knowledgeApi } from './knowledgeApi';
import { KnowledgeNavBar } from './KnowledgeNavBar';
import { pageSize } from './OperationsControls';
import { IngestProgressView, type DailyIngestRow, type IngestFailureRow, type IngestPinRow, type IngestProgressData } from './KnowledgeOpsViews';

const pageStyle = { padding: '24px 16px', maxWidth: 1320, margin: '0 auto' } as const;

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
  const [loading, setLoading] = useState(true);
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
