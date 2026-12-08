import { useState, useEffect } from 'react';
import { ceoPlanningApi, type DailyPushSettings } from './planningApi';

type Props = { workspaceId: string; scopeId: string | null; useModelReport: boolean };
const sources = { explicit: '本次指定', environment: '环境变量', override: '日报覆盖', default: '默认' };
export function BoundPushSettingsPanel(props: Props) {
  return <Settings key={props.workspaceId + '/' + (props.scopeId ?? '')} {...props} />;
}
function Settings({ workspaceId, scopeId, useModelReport }: Props) {
  const [settings, setSettings] = useState<DailyPushSettings>(),
    [override, setOverride] = useState(''),
    [base, setBase] = useState(''),
    [once, setOnce] = useState('');
  const [hash, setHash] = useState(''),
    [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0);
  const effective = once ? { ref: once, source: 'explicit' as const } : settings?.effective;
  function accept(s: DailyPushSettings) {
    setSettings(s);
    setOverride(s.overrideRef ?? '');
    setBase(s.defaultRef ?? '');
    setHash('');
    setReason('');
  }
  useEffect(() => {
    const abort = new AbortController();
    ceoPlanningApi.getBoundPushSettings(workspaceId, abort.signal).then(
      (s) => {
        if (!abort.signal.aborted) accept(s);
      },
      (e) => {
        if (!abort.signal.aborted) setError(e.message);
      },
    );
    return () => abort.abort();
  }, [workspaceId, retry]);
  async function save() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      accept(await ceoPlanningApi.saveBoundPushSettings(workspaceId, override || null, base || null));
      setMessage('推送设置已保存');
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }
  async function send(confirmed = false) {
    if (!effective || busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const r = await ceoPlanningApi.pushFeishu({
        workspaceId,
        scopeId,
        destinationRef: once || undefined,
        expectedRef: effective.ref,
        useModelReport,
        dryRun: false,
        humanConfirmed: confirmed,
        confirmationReason: confirmed ? reason.trim() : undefined,
        confirmationHash: confirmed ? hash : undefined,
      });
      if (r.blocked) {
        setHash(r.gate.payloadHash);
        setMessage(r.message);
      } else {
        setHash('');
        setReason('');
        setMessage(r.delivered ? '已发送至 ' + effective.ref : '接收端尚未确认收件');
      }
    } catch (e) {
      setHash('');
      setReason('');
      setError(e instanceof Error ? e.message : '推送失败');
    } finally {
      setBusy(false);
    }
  }
  const options = (s: DailyPushSettings) => s.destinations.map((ref) => <option key={ref}>{ref}</option>);
  return (
    <section className="planning-agenda" aria-label="日报推送">
      <h2>日报推送</h2>
      {settings ? (
        <>
          <div className="plan-controls">
            {settings.canEdit && (
              <>
                <label>
                  日报覆盖{' '}
                  <select disabled={busy} value={override} onChange={(e) => setOverride(e.target.value)}>
                    <option value="">未设置</option>
                    {options(settings)}
                  </select>
                </label>
                <label>
                  默认目的地{' '}
                  <select disabled={busy} value={base} onChange={(e) => setBase(e.target.value)}>
                    <option value="">未设置</option>
                    {options(settings)}
                  </select>
                </label>
                <button
                  disabled={
                    busy || ((settings.overrideRef ?? '') === override && (settings.defaultRef ?? '') === base)
                  }
                  onClick={save}
                >
                  保存推送设置
                </button>
              </>
            )}
            <label>
              本次目的地{' '}
              <select
                disabled={busy}
                value={once}
                onChange={(e) => {
                  setOnce(e.target.value);
                  setHash('');
                  setReason('');
                  setMessage('');
                }}
              >
                <option value="">使用当前设置</option>
                {options(settings)}
              </select>
            </label>
          </div>
          <p>
            {effective
              ? '当前目的地 ' + effective.ref + ' · ' + sources[effective.source]
              : '当前工作区没有可用的推送目的地'}
          </p>
          {hash ? (
            <>
              <label>
                商密发送确认理由 <input value={reason} onChange={(e) => setReason(e.target.value)} />
              </label>
              <button disabled={busy || !reason.trim()} onClick={() => send(true)}>
                确认发送
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  setHash('');
                  setReason('');
                  setMessage('');
                }}
              >
                取消
              </button>
            </>
          ) : (
            <button disabled={busy || !effective} onClick={() => send()}>
              {busy ? '处理中…' : '立即推送日报'}
            </button>
          )}
        </>
      ) : (
        !error && <p>加载推送设置…</p>
      )}
      {message && <p role="status">{message}</p>}
      {error && (
        <p role="alert">
          {error}{' '}
          <button
            disabled={busy}
            onClick={() => {
              setError('');
              setRetry((r) => r + 1);
            }}
          >
            刷新设置
          </button>
        </p>
      )}
    </section>
  );
}
