import { useEffect, useRef, useState } from 'react';
import { meetingNotesApi, streamRunProgress, type MeetingRunMode, type StreamProgressEvent } from '../../../api/meetingNotes';
import { StagedRunDetails } from '../../../prototype/meeting/GenerationCenter';

interface ProgressProps {
  onBack: () => void;
  runId: string | null;
  onViewRun: (runId: string) => void;
  onGoMultiView: (meetingId: string) => void;
  onRetry?: () => Promise<boolean>;
  onAssetIdRecovered: (assetId: string) => void;
  onFallbackRun: (runId: string) => void;
  onRunMetaRecovered: (meta: { preset: string; mode: MeetingRunMode }) => void;
}

interface RunData {
  state: string;
  progress?: number;
  progressPct?: number;
  meetingId?: string;
  result?: { meetingId?: string };
  tokens?: number | { input?: number; output?: number };
  costTokens?: number;
  costUsd?: number;
  costMs?: number;
  currentStep?: string;
  llmCalls?: number;
  metadata?: {
    currentStep?: string;
    llmCalls?: number;
    mode?: MeetingRunMode;
    modeDecision?: { auto?: boolean };
    fallback?: { runId?: string };
  };
  surfaces?: {
    dispatchPlan?: { experts?: Array<{ expertId: string; label: string; axes?: string[]; completedSubDims?: string[]; subDims?: string[] }> };
    decorators?: { applied?: string[] };
    synthesis?: { deliverables?: Array<{ key: string; label?: string; count?: number; generated?: boolean }> };
  };
  errorMessage?: string;
  preset?: string;
  scope?: { kind?: string; id?: string };
}

const modeNames: Record<MeetingRunMode, string> = {
  'multi-axis': '分视角分析', 'claude-cli': '深度分析', 'api-oneshot': '一次生成', staged: '分层分析',
};

function isComplete(state: string) {
  return ['succeeded', 'done', 'completed'].includes(state);
}

function isStopped(state: string) {
  return ['failed', 'cancelled'].includes(state);
}

function meetingIdOf(run?: RunData) {
  return run?.meetingId ?? run?.result?.meetingId ?? (run?.scope?.kind === 'meeting' ? run.scope.id : undefined);
}

function RunDetails({ run, live }: { run: RunData; live?: StreamProgressEvent }) {
  const tokens = typeof run.tokens === 'object' ? run.tokens : undefined;
  const input = tokens?.input;
  const output = tokens?.output;
  const total = typeof run.tokens === 'number' ? run.tokens : run.costTokens;
  const calls = run.llmCalls ?? run.metadata?.llmCalls;
  const dimensions = run.surfaces?.dispatchPlan?.experts;
  const parts = run.surfaces?.synthesis?.deliverables;
  const applied = run.surfaces?.decorators?.applied;
  const metrics: string[] = [];
  if (input && output) {
    metrics.push('输入 ' + input.toLocaleString() + ' tokens', '输出 ' + output.toLocaleString() + ' tokens');
  } else if (total && total > 0) {
    metrics.push('共 ' + total.toLocaleString() + ' tokens');
  } else if (live?.tokensSoFar) {
    metrics.push('已生成 ' + live.tokensSoFar.toLocaleString() + ' tokens');
  }
  if (calls) metrics.push('模型调用 ' + calls + ' 次');
  if (run.costMs) metrics.push('用时 ' + (run.costMs / 1000).toFixed(1) + ' 秒');
  if (run.costUsd) metrics.push('费用 $' + run.costUsd.toFixed(4));
  const experts = Array.isArray(dimensions) ? dimensions.filter(e => e?.label) : [];
  const deliveries = Array.isArray(parts) ? parts.filter(part => part?.label || part?.key) : [];
  const decorators = Array.isArray(applied) ? applied.filter(item => typeof item === 'string') : [];
  if (!metrics.length && !experts.length && !deliveries.length && !decorators.length) return null;
  return <details className="mn-task-details">
    <summary>分析明细</summary>
    {metrics.length > 0 && <p>{metrics.join(' · ')}</p>}
    {experts.length > 0 && <>
      <h3>参与专家</h3>
      <ul>{experts.map(expert => <li key={expert.expertId}>
        {expert.label} {Array.isArray(expert.axes) && expert.axes.join(' · ')}
        {Array.isArray(expert.completedSubDims) && Array.isArray(expert.subDims) && expert.subDims.length > 0 &&
          '（已完成 ' + expert.completedSubDims.length + '/' + expert.subDims.length + ' 项）'}
      </li>)}</ul>
    </>}
    {deliveries.length > 0 && <>
      <h3>分析结果</h3>
      <ul>{deliveries.map(part => <li key={part.key}>
        {part.label || part.key} · {part.generated ? '已生成' : '未生成'}
        {typeof part.count === 'number' && '（' + part.count + ' 条）'}
      </li>)}</ul>
    </>}
    {decorators.length > 0 && <p>分析策略 · {decorators.join(' · ')}</p>}
  </details>;
}

// The wizard keys this view by run id. Polling drives terminal state, the stream supplies live detail.
export function FlowProcessing(props: ProgressProps) {
  const { runId, onRetry } = props;
  const callbacks = useRef(props);
  useEffect(() => { callbacks.current = props; });
  const [run, setRun] = useState<RunData>();
  const [live, setLive] = useState<StreamProgressEvent>();
  const [switching, setSwitching] = useState(false);
  const [readError, setReadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState('');
  const state = run?.state ?? '';
  const done = isComplete(state);
  const stopped = isStopped(state);
  const pending = !!runId && !done && !stopped && !readError;

  useEffect(() => {
    if (!runId) return;
    const id = runId;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let consecutiveErrors = 0;
    let fallbackChecks = 0;
    let recovered = false;

    const poll = async () => {
      try {
        const result: RunData = await meetingNotesApi.getRun(id);
        if (!active) return;
        if (!result?.state) throw new Error('任务状态暂不可用');
        consecutiveErrors = 0;
        if (result.state === 'failed') {
          const fallback = result.metadata?.fallback?.runId;
          if (fallback && fallback !== id) {
            callbacks.current.onFallbackRun(fallback);
            return;
          }
          // The worker publishes the replacement shortly after marking the first attempt failed.
          if (result.metadata?.mode === 'claude-cli' && result.metadata.modeDecision?.auto && fallbackChecks++ < 5) {
            setSwitching(true);
            timer = setTimeout(poll, 2000);
            return;
          }
        }
        setSwitching(false);
        setRun(result);
        const mid = meetingIdOf(result);
        if (mid) callbacks.current.onAssetIdRecovered(mid);
        if (!recovered && result.preset && result.metadata?.mode) {
          recovered = true;
          callbacks.current.onRunMetaRecovered({ preset: result.preset, mode: result.metadata.mode });
        }
        if (!isComplete(result.state) && !isStopped(result.state)) timer = setTimeout(poll, 2000);
      } catch (error) {
        if (!active) return;
        const missing = error instanceof Error && error.message.includes('→ 404');
        if (missing || ++consecutiveErrors >= 3) {
          setReadError(missing ? '任务不存在或已失效。' : '暂时无法读取任务状态，稍后可重新查询。');
          return;
        }
        timer = setTimeout(poll, 1500 * 2 ** (consecutiveErrors - 1));
      }
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [runId, attempt]);

  useEffect(() => {
    if (!runId || !pending) return;
    return streamRunProgress(runId, { onProgress: setLive, onTerminal: () => setLive(undefined) });
  }, [runId, pending]);

  const failedRead = !runId || !!readError;
  const heading = failedRead ? '无法读取任务' : switching ? '正在切换分析方式' : done ? '解析完成'
    : state === 'cancelled' ? '任务已取消' : stopped ? '解析失败' : state === 'queued' ? '等待解析'
    : state ? '正在解析会议' : '正在读取任务';
  const step = live?.message || run?.currentStep || run?.metadata?.currentStep;
  const progress = live?.ratio != null ? live.ratio * 100 : run?.progressPct ?? run?.progress;
  const percent = progress && progress > 0 ? Math.min(Math.round(progress), 100) : undefined;
  const meetingId = meetingIdOf(run);
  const mode = run?.metadata?.mode;

  return <section className="meeting-import mn-task">
    <header aria-live="polite">
      {mode && <p>{modeNames[mode]}</p>}
      <h1>{heading}</h1>
      {pending && !switching && step && <p>{step}</p>}
      {failedRead && <p role="alert">{readError || '缺少任务编号。'}</p>}
      {stopped && run?.errorMessage && <p role="alert">{run.errorMessage}</p>}
      {done && !meetingId && <p>这次任务没有关联到单场会议，请在任务详情中查看结果。</p>}
    </header>
    {pending && <>
      <div className="mn-task-progress">
        <progress max={100} value={percent} aria-label="解析进度" />
        {percent !== undefined && <span>{percent}%</span>}
      </div>
      {!switching && live?.snippet && <pre>{live.snippet}</pre>}
      <p>可以离开本页，稍后在「生成任务」中查看进度。</p>
    </>}
    <div className="mn-import-actions">
      {!done && <button onClick={props.onBack} disabled={retrying}>{meetingId ? '调整分析方式' : '返回选择资料'}</button>}
      {runId && <button onClick={() => props.onViewRun(runId)}>查看任务</button>}
      {done && meetingId && <button className="mn-primary" onClick={() => props.onGoMultiView(meetingId)}>打开会议</button>}
      {readError && <button className="mn-primary" onClick={() => {
        setReadError(''); setLive(undefined); setAttempt(value => value + 1);
      }}>重新读取</button>}
      {stopped && meetingId && onRetry && <button className="mn-primary" disabled={retrying} onClick={async () => {
        setRetrying(true);
        setRetryError('');
        const ok = await onRetry();
        setRetrying(false);
        if (!ok) setRetryError('未能重试，请调整分析方式后重新提交。');
      }}>{retrying ? '正在提交…' : '重试本次任务'}</button>}
    </div>
    {retryError && <p role="alert">{retryError}</p>}
    {run && !failedRead && <RunDetails run={run} live={pending ? live : undefined} />}
    {mode === 'staged' && runId && <StagedRunDetails runId={runId} />}
  </section>;
}
