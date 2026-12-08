import { useEffect, useRef, useState } from 'react';
import {
  sourceLabels,
  storiesApi,
  type StoryContext,
  type StoryNode,
  type InfographicResponse,
} from './storiesApi';

type Props = { ctx: StoryContext; lineKey: string; members: StoryNode[] };
const identity = (m: Pick<StoryNode, 'kind' | 'id'>) => m.kind + ':' + m.id;
const messages: Record<string, string> = {
  disabled: '当前工作区尚未启用出图任务',
  unconfigured: '尚未配置出图模型',
  limited: '今日出图额度已用完',
  in_flight: '同一份材料正在出图，请稍后查看',
  failed: '出图失败，请重试',
  changed: '证据或密级有变化，请重新核对所选材料',
  generated: '信息图已生成',
  cached: '已读取该组证据的缓存图片',
};
export function InfographicPanel(props: Props) {
  const key = JSON.stringify([
    props.ctx.workspaceId,
    props.ctx.scopeId,
    props.ctx.source,
    props.lineKey,
    props.members.map((m) => [identity(m), m.title, m.at]),
  ]);
  return <Selection {...props} key={key} />;
}
function Selection({ ctx, lineKey, members }: Props) {
  const [selected, setSelected] = useState(() => new Set(members.slice(0, 20).map(identity)));
  const [result, setResult] = useState<InfographicResponse>(),
    [reason, setReason] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const request = useRef<AbortController>();
  useEffect(() => () => request.current?.abort(), []);
  function toggle(key: string) {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSelected(next);
    setResult(undefined);
    setReason('');
    setError('');
  }
  async function generate(confirm = false) {
    if (request.current || !selected.size) return;
    const controller = new AbortController();
    request.current = controller;
    const approval =
      confirm && result?.gate ? { auditId: result.gate.auditId, reason: reason.trim() } : undefined;
    setBusy(true);
    setResult(undefined);
    setError('');
    setReason('');
    try {
      const value = await storiesApi.infographic(
        ctx,
        lineKey,
        members.filter((m) => selected.has(identity(m))).map(({ kind, id }) => ({ kind, id })),
        approval,
        controller.signal,
      );
      if (!controller.signal.aborted) setResult(value);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      request.current = undefined;
    }
  }
  const image = result?.image,
    url = image ? 'data:' + image.mimeType + ';base64,' + image.data : undefined;
  return (
    <>
      <fieldset disabled={busy}>
        <legend>出图证据（已选 {selected.size} / 最多 20 项）</legend>
        <p>出图端将收到所选节点的标题、日期及可用摘录。商密材料需要逐次确认。</p>
        {members.map((m) => (
          <label key={identity(m)} style={{ display: 'block' }}>
            <input
              type="checkbox"
              aria-label={'选用' + m.title}
              checked={selected.has(identity(m))}
              disabled={!selected.has(identity(m)) && selected.size >= 20}
              onChange={() => toggle(identity(m))}
            />
            {sourceLabels[m.kind]} · {m.title}
          </label>
        ))}
      </fieldset>
      {result?.status === 'blocked' && result.gate ? (
        <section aria-label="本次商密出图确认">
          <p>所选材料包含商密，目的地为 {result.destination}。</p>
          <ul>
            {members
              .filter((m) => result.gate!.secretItemIds.includes(identity(m)))
              .map((m) => (
                <li key={identity(m)}>
                  {sourceLabels[m.kind]} · {m.title}
                </li>
              ))}
          </ul>
          <label>
            确认理由{' '}
            <input
              aria-label="确认理由"
              maxLength={250}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>{' '}
          <button aria-label="确认本次出图" disabled={!reason.trim() || busy} onClick={() => generate(true)}>
            确认本次出图
          </button>{' '}
          <button
            onClick={() => {
              setResult(undefined);
              setReason('');
            }}
          >
            取消
          </button>
        </section>
      ) : (
        <button aria-label="生成信息图" disabled={busy || !selected.size} onClick={() => generate()}>
          生成信息图
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      <p role="status">{busy ? '正在处理出图请求…' : result && messages[result.status]}</p>
      {url && image && (
        <figure>
          <img src={url} alt="所选故事线证据的信息图" style={{ maxWidth: '100%', height: 'auto' }} />
          <figcaption>
            <a
              aria-label="下载信息图"
              download={'故事线信息图.' + (image.mimeType === 'image/png' ? 'png' : 'jpg')}
              href={url}
            >
              下载信息图
            </a>
          </figcaption>
        </figure>
      )}
    </>
  );
}
