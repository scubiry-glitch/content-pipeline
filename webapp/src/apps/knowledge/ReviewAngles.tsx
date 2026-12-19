import { useState } from 'react';
import { angleApi, type ReviewPacket } from './angleApi';
import type { GraphContext } from './graphApi';

export function ReviewAngles({
  preview,
  ctx,
  refresh,
}: {
  preview: ReviewPacket;
  ctx: GraphContext;
  refresh: () => void;
}) {
  const [confirmed, confirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, message] = useState('');
  async function review() {
    if (!confirmed || busy) return;
    setBusy(true);
    message('');
    try {
      const result = await angleApi(ctx).review(preview.revision);
      const state = result.data.status;
      if (state === 'generated' || state === 'cached') refresh();
      else
        message(
          state === 'disabled'
            ? '工作区尚未启用摘要模型。'
            : state === 'limited'
              ? '已达到今日模型额度。'
              : state === 'in_flight'
                ? '正在复核，请稍后刷新。'
                : '复核未通过，已保留跨会候选。',
        );
    } catch {
      message('未能完成复核，请刷新并重新核对材料。');
    } finally {
      confirm(false);
      setBusy(false);
    }
  }
  return (
    <details className="kb-angle-review">
      <summary>用模型筛选长期视角</summary>
      <p>
        将以下候选、议题和会议事实节选发送给知识库配置的模型，可能包含敏感信息。消耗摘要额度，结果供本范围共享。确认前请核对全部材料，包括已固定或忽略的候选。
      </p>
      <div className="kb-angle-packet">
        {preview.packet.map((group, i) => (
          <section key={i}>
            <strong>{group.topic}</strong>
            <ol>
              {group.facts.map((f) => (
                <li key={f.id}>
                  {[f.date, '会议 ' + f.meeting, '线 ' + f.line, f.kind, f.agenda, f.text]
                    .filter(Boolean)
                    .join(' · ')}
                </li>
              ))}
            </ol>
          </section>
        ))}
      </div>
      <label>
        <input
          type="checkbox"
          disabled={busy}
          checked={confirmed}
          onChange={(e) => confirm(e.target.checked)}
        />
        我已核对并同意发送以上材料
      </label>
      <button disabled={!confirmed || busy} onClick={review}>
        {busy ? '正在归纳…' : '确认发送并归纳'}
      </button>
      {status && <p role="status">{status}</p>}
    </details>
  );
}
