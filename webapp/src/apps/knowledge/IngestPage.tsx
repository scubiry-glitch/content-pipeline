import { useState } from 'react';
import { WorkspaceBoard, boardUrl, useBoard, Pager, pageSize, type BoardContext } from './OperationsControls';
import { Pending } from './useKnowledgeRead';
type Progress = {
  meeting: { ingested: number };
  document: { ingested: number; archiveRecords: number; cited: number; factsDeferred: number };
  discussion: { ingested: number; sourceConnected: boolean };
};
type Day = { day: string; meeting: number; document: number; discussion: number };
type Pin = { origin: string; key: string; title: string | null; assetId: string | null; status: string };
type Failure = { kind: string; assetId: string; failureId: string; stage: string; at: string | null };
function Intake(ctx: BoardContext) {
  const [days, setDays] = useState(7),
    [offset, setOffset] = useState(0),
    [issueOffset, setIssueOffset] = useState(0),
    [rev, refresh] = useState(0);
  const progress = useBoard<Progress>(boardUrl('ingest/progress', ctx), rev),
    daily = useBoard<Day[]>(boardUrl('ingest/daily', ctx, { days }), rev);
  const pins = useBoard<Pin[]>(boardUrl('ingest/pins', ctx, { limit: pageSize + 1, offset }), rev);
  const errors = useBoard<Failure[]>(
    boardUrl('ingest/failures', ctx, { limit: pageSize + 1, offset: issueOffset }),
    rev,
  );
  const p = progress?.data;
  return (
    <main className="story-page">
      <h1>入库进度</h1>
      <button onClick={() => refresh((v) => v + 1)}>刷新进度</button>
      {!p ? (
        <Pending error={progress?.error} />
      ) : (
        <section className="story-topic">
          <h2>已入库</h2>
          <p>
            会议 {p.meeting.ingested} · 文档 {p.document.ingested} · 讨论 {p.discussion.ingested}
          </p>
          <p>
            归档来源记录 {p.document.archiveRecords} · 已引用文档 {p.document.cited} · 暂缓提取事实{' '}
            {p.document.factsDeferred}
          </p>
          <p>群讨论源{p.discussion.sourceConnected ? '已连接' : '尚未连接'}</p>
        </section>
      )}
      <h2>每日入库量</h2>
      <label>
        UTC 日期范围{' '}
        <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {[7, 30, 90].map((n) => (
            <option key={n} value={n}>
              近 {n} 天
            </option>
          ))}
        </select>
      </label>
      {daily?.data ? (
        <table>
          <thead>
            <tr>
              {['日期', '会议', '文档', '讨论'].map((s) => (
                <th key={s}>{s}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {daily.data
              .slice()
              .reverse()
              .map((d) => (
                <tr key={d.day}>
                  <td>{d.day}</td>
                  <td>{d.meeting}</td>
                  <td>{d.document}</td>
                  <td>{d.discussion}</td>
                </tr>
              ))}
          </tbody>
        </table>
      ) : (
        <Pending error={daily?.error} />
      )}
      <section className="story-topic">
        <h2>关键文档引用</h2>
        {pins?.data ? (
          <>
            {!pins.data.length && <p>暂无引用</p>}
            <ul>
              {pins.data.slice(0, pageSize).map((p) => (
                <li key={p.origin + ':' + p.key}>
                  {p.title || p.key} · {p.origin === 'local' ? '本地' : '115'} ·{' '}
                  {{ linked: '已关联', unresolved: '待匹配', ambiguous: '多份匹配' }[p.status] ?? p.status}
                </li>
              ))}
            </ul>
            <Pager offset={offset} more={pins.data.length > pageSize} onChange={setOffset} />
          </>
        ) : (
          <Pending error={pins?.error} />
        )}
      </section>
      <section className="story-topic">
        <h2>失败记录</h2>
        {errors?.data ? (
          <>
            {!errors.data.length && <p>暂无失败记录</p>}
            <ul>
              {errors.data.slice(0, pageSize).map((e) => (
                <li key={e.stage + ':' + e.failureId}>
                  {e.assetId} · {e.stage} · {e.at?.slice(0, 10)}
                </li>
              ))}
            </ul>
            <Pager offset={issueOffset} more={errors.data.length > pageSize} onChange={setIssueOffset} />
          </>
        ) : (
          <Pending error={errors?.error} />
        )}
      </section>
    </main>
  );
}
export const IngestPage = () => <WorkspaceBoard view={Intake} />;
