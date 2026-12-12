import { useCallback, useEffect, useMemo, useState } from 'react';
import { useWorkspaceContext } from '../../shared';
import { KbPipelineRunsSection } from './KbPipelineRunsSection';
import { ArchiveChainSection } from './ArchiveChainSection';
import { useAuth } from '../../contexts/AuthContext';
import { knowledgeApi, type QcDay } from './knowledgeApi';
import { KnowledgeNavBar } from './KnowledgeNavBar';
import { type BoardContext } from './OperationsControls';
import { RunsStatusView, FAILURE_PAGE_SIZE } from './KnowledgeOpsViews';

const pageStyle = { padding: '24px 16px', maxWidth: 1320, margin: '0 auto' } as const;

export function RunsStatusPage() {
  const { workspaceId } = useWorkspaceContext();
  const { user } = useAuth();
  const [latestQc, setLatestQc] = useState<QcDay | null | undefined>(undefined);
  const [failureCount, setFailureCount] = useState<number | null>(null);
  const [resplitCount, setResplitCount] = useState<number | null>(null);
  const [reviewCount, setReviewCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [runningQc, setRunningQc] = useState(false);
  const [runsTick, setRunsTick] = useState(0);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const runsCtx: BoardContext = useMemo(() => ({ workspaceId }), [workspaceId, runsTick]);

  const load = useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.allSettled([
      knowledgeApi.getQcDaily(14, workspaceId),
      knowledgeApi.getIngestFailures(FAILURE_PAGE_SIZE, 0),
      knowledgeApi.getPendingResplits(),
      knowledgeApi.getGraph(),
    ])
      .then(([qc, fails, resplits, graph]) => {
        if (cancelled) return;
        setLatestQc(qc.status === 'fulfilled' && Array.isArray(qc.value?.days) ? qc.value.days[0] ?? null : undefined);
        setFailureCount(fails.status === 'fulfilled' && Array.isArray(fails.value) ? fails.value.length : null);
        setResplitCount(resplits.status === 'fulfilled' && Array.isArray(resplits.value) ? resplits.value.length : null);
        setReviewCount(graph.status === 'fulfilled' ? graph.value?.data?.reviewCount ?? null : null);
        const failed = [qc, fails, resplits, graph]
          .map((result, i) => result.status === 'rejected' ? ['每日质检', '入库失败项', '重拆队列', '复核数'][i] : null)
          .filter(Boolean);
        if (failed.length) setError(failed.join('、') + '暂时不可用');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, retry]);

  useEffect(() => load(), [load]);

  const handleRunQc = async () => {
    setRunningQc(true);
    try {
      const day = await knowledgeApi.runQc();
      setLatestQc(day);
      setRunsTick((v) => v + 1);
    } catch (e: any) {
      setError(String(e?.message ?? e));
    } finally {
      setRunningQc(false);
    }
  };

  return (
    <div style={pageStyle}>
      <KnowledgeNavBar />
      <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>知识流水线运行状况</h1>
      <p style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, margin: '0 0 14px' }}>
        查看质检结果、入库失败项和待复核记录。
      </p>
      {error && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', fontSize: 13, marginBottom: 10 }}>加载失败：{error} <button type="button" onClick={() => { setRetry(n => n + 1); setRunsTick(t => t + 1); }}>重试</button></div>}
      {loading && !latestQc && <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>加载中…</div>}
      <RunsStatusView
        latestQc={latestQc}
        failureCount={failureCount}
        resplitCount={resplitCount}
        reviewCount={reviewCount}
        onTriggerQc={loading ? undefined : handleRunQc}
        runningQc={runningQc}
      />
      {user?.isSuperAdmin && <ArchiveChainSection />}
      <KbPipelineRunsSection ctx={runsCtx} refreshSignal={runsTick} />
    </div>
  );
}
