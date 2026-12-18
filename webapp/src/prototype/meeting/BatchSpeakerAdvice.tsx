import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  meetingNotesApi,
  type SpeakerSuggestion,
  type SpeakerLead,
  type SpeakerAdviceResponse,
} from '../../api/meetingNotes';

type Target = { participantId: string; sourceVersion: string };
type Result = {
  phase: 'loading' | 'done' | 'error';
  items: (SpeakerSuggestion | SpeakerLead)[];
  response?: SpeakerAdviceResponse;
};
const key = (t: Target) => t.participantId + '/' + t.sourceVersion;
export const disclosure =
  '每个标签分三轮调用模型，先分析本场发言，再查历史分工，最后核对反证。将向配置的模型发送本场标签和发言片段、同一工作区其他会议的标题与相关片段，以及候选姓名和别名。没有候选档案时也会推断称呼或职责，不自动建档或绑定。';

function useQueue(meetingId: string, targetsNow?: Target[]) {
  const allowed = useRef(targetsNow);
  useEffect(() => {
    allowed.current = targetsNow;
  }, [targetsNow]);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [busy, setBusy] = useState(false);
  const [queue, setQueue] = useState<string[]>([]);
  const active = useRef(false);
  const stopped = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stopped.current = true;
    };
  }, []);
  async function run(targets: Target[]) {
    if (active.current || !targets.length) return;
    active.current = true;
    stopped.current = false;
    setBusy(true);
    setQueue(targets.map(key));
    for (const t of targets) {
      if (stopped.current || !mounted.current) break;
      if (allowed.current && !allowed.current.some((row) => key(row) === key(t))) {
        setQueue((prev) => prev.slice(1));
        continue;
      }
      const update = (phase: Result['phase'], response?: SpeakerAdviceResponse) => {
        if (mounted.current)
          setResults((prev) => ({
            ...prev,
            [key(t)]: { phase, response, items: response ? [...response.items, ...(response.leads ?? [])] : [] },
          }));
      };
      update('loading');
      try {
        const response = await meetingNotesApi.adviseSpeaker(meetingId, t.participantId, t.sourceVersion);
        update('done', response);
      } catch {
        update('error');
      }
      if (mounted.current) setQueue((prev) => prev.slice(1));
    }
    active.current = false;
    if (mounted.current) {
      setBusy(false);
      setQueue([]);
    }
  }
  return {
    results,
    run,
    busy,
    queue,
    stop: () => {
      stopped.current = true;
      setQueue((prev) => prev.slice(0, 1));
    },
  };
}
const AdviceContext = createContext<ReturnType<typeof useQueue> | null>(null);

export function useSpeakerAdvice(meetingId: string, participantId: string, sourceVersion?: string) {
  const single = useQueue(meetingId);
  const state = useContext(AdviceContext) ?? single;
  const target = { participantId, sourceVersion: sourceVersion ?? '' };
  const id = key(target);
  const result = state.results[id];
  return {
    busy: state.busy,
    phase: state.queue.includes(id) && state.queue[0] !== id ? 'queued' : result?.phase,
    response: result?.response,
    suggestions: result?.items ?? [],
    request: () => state.run([target]),
  };
}

const button = {
  border: '1px solid var(--line)',
  background: 'var(--paper)',
  color: 'var(--ink)',
  borderRadius: 6,
  padding: '6px 10px',
  fontSize: 12,
  cursor: 'pointer',
};
export function BatchSpeakerAdvice({
  meetingId,
  targets,
  children,
}: {
  meetingId: string;
  targets: Target[];
  children: ReactNode;
}) {
  const state = useQueue(meetingId, targets);
  const [confirm, setConfirm] = useState<Target[]>([]);
  const rows = [...new Map(targets.map((t) => [key(t), t])).values()];
  const failed = rows.filter((t) => state.results[key(t)]?.phase === 'error');
  const ready = rows.filter((t) => state.results[key(t)]?.phase === 'done');
  const remaining = rows.filter((t) => !state.results[key(t)]);
  const valid = confirm.filter((t) => rows.some((r) => key(r) === key(t)));
  const returned = ready.filter((t) => state.results[key(t)].response?.modelCalled === true).length;
  const count = ready.filter((t) => state.results[key(t)].items.length).length;
  const tiers = { high: 0, medium: 0, low: 0 };
  for (const t of ready) {
    const first = state.results[key(t)].items[0];
    if (first?.tier) tiers[first.tier]++;
  }
  return (
    <AdviceContext.Provider value={state}>
      {rows.length > 0 && (
        <div
          style={{
            background: 'var(--paper-2)',
            borderRadius: 8,
            padding: 12,
            marginBottom: 8,
            fontSize: 12,
            lineHeight: 1.65,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 13 }}>本场模型推荐</strong>
            <span role="status" style={{ flex: 1, minWidth: 126 }}>
              {ready.length || failed.length || state.busy
                ? `已处理 ${ready.length + failed.length}/${rows.length} · 模型返回 ${returned} · 有建议 ${count} · 失败 ${failed.length}`
                : `${rows.length} 个待确认标签`}
              {tiers.high + tiers.medium + tiers.low > 0 && (
                <div>{`按每个编号的最高等级统计 · 高可信 ${tiers.high} · 中可信 ${tiers.medium} · 低可信 ${tiers.low}`}</div>
              )}
            </span>
            {state.busy
              ? state.queue.length > 1 && (
                  <button type="button" style={button} onClick={state.stop}>
                    停止后续请求
                  </button>
                )
              : !valid.length && (
                  <>
                    {failed.length > 0 && (
                      <button type="button" style={button} onClick={() => setConfirm(failed)}>
                        重试失败项
                      </button>
                    )}
                    <button
                      type="button"
                      style={{ ...button, color: 'var(--paper)', background: 'var(--ink)' }}
                      onClick={() => setConfirm(remaining.length ? remaining : rows)}
                    >
                      {remaining.length === rows.length
                        ? '全部推荐'
                        : remaining.length
                          ? '推荐剩余标签'
                          : '全部重新推荐'}
                    </button>
                  </>
                )}
          </div>
          {!state.busy && valid.length > 0 && (
            <div style={{ marginTop: 8 }}>
              本次将逐条处理 {valid.length} 个标签。{disclosure} 离开参会人页会停止后续请求。
              <div style={{ marginTop: 6 }}>
                <button
                  type="button"
                  style={button}
                  onClick={() => {
                    setConfirm([]);
                    return state.run(valid);
                  }}
                >
                  确认发送并推荐
                </button>{' '}
                <button type="button" style={button} onClick={() => setConfirm([])}>
                  取消
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {children}
    </AdviceContext.Provider>
  );
}
