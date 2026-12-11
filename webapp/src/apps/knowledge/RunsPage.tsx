import { ExternalSchedulesSection } from './ExternalSchedulesSection';
import { useState } from 'react';
import { WorkspaceBoard, boardUrl, useBoard, Pager, pageSize, type BoardContext } from './OperationsControls';
import { Pending } from './useKnowledgeRead';
const tasks = {
  archive_import: '归档导入',
  storyline_rebuild: '故事线重建',
  quality_check: '质检',
  self_heal: '讨论自愈',
  storyline_reorg: '故事线重整',
};
const states = { running: '进行中', succeeded: '成功', partial: '部分成功', failed: '失败' };
const counts: Record<string, string> = {
  created: '新增',
  duplicates: '重复',
  refreshed: '更新',
  held: '暂缓',
  changedSubjects: '变更主体',
  skippedSubjects: '跳过主体',
  linesWritten: '写入线',
  membersWritten: '写入成员',
  hashesWritten: '更新指纹',
  dimensions: '维度',
  changed: '调整',
  llmCalls: '模型调用',
  errors: '错误',
  baseline: '建立基线',
  lines: '线',
  members: '成员',
  linesAdded: '新增线',
  linesRemoved: '消失线',
  joined: '加入',
  left: '离开',
  moved: '移动',
};
type Run = {
  id: string;
  task: keyof typeof tasks;
  status: keyof typeof states;
  startedAt: string;
  finishedAt: string | null;
  counts: Record<string, number>;
};
type History = {
  tracking: boolean;
  latest: Run[];
  runs: Run[];
  total: number;
  daily: { day: string; status: string; overall: number | null }[];
  receipts: { count: number; latest: string }[];
};
const time = (value: string) => value.replace('T', ' ').slice(0, 19);
const eventLabels: Record<string, string> = {
  line_added: '新增故事线', line_removed: '移除故事线', member_joined: '成员加入',
  member_left: '成员离开', member_moved: '成员移动', split: '拆分', regrouped: '重新分组',
  new: '新建', gone: '消失', rekeyed: '标识变更', rerouted: '路由变更', manual_include: '人工纳入',
  manual_exclude: '人工排除', question_topic: '议题匹配', rule: '路由规则', aggregation: '聚合', unmatched: '不再匹配',
};
type ReorgEvent = { id: string; run_at: string; event: string; line_label: string;
  from_line_label: string | null; reason: string; member_id: string | null };
function HistoryView(ctx: BoardContext) {
  const [task, setTask] = useState(''),
    [status, setStatus] = useState(''),
    [days, setDays] = useState(30),
    [offset, setOffset] = useState(0),
    [revision, refresh] = useState(0);
  const result = useBoard<History>(
      boardUrl('runs', ctx, { task, status, days, offset, limit: pageSize }),
      revision,
    ),
    data = result?.data;
  const log = useBoard<{ events: ReorgEvent[] }>(
    `/content-library/storylines/reorg/events?workspaceId=${ctx.workspaceId}&days=${days}&limit=200`, revision);
  return (
    <main className="story-page">
      <h1>调度历史与运行状况</h1>
      <div className="story-filters">
        <label>
          任务{' '}
          <select
            value={task}
            onChange={(e) => {
              setTask(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">全部任务</option>
            {Object.entries(tasks).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          状态{' '}
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">全部状态</option>
            {Object.entries(states).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          时间范围{' '}
          <select
            value={days}
            onChange={(e) => {
              setDays(Number(e.target.value));
              setOffset(0);
            }}
          >
            {[7, 30, 90, 366].map((n) => (
              <option key={n} value={n}>
                近 {n} 天
              </option>
            ))}
          </select>
        </label>
        <button onClick={() => refresh((v) => v + 1)}>刷新</button>
      </div>
      <ExternalSchedulesSection revision={revision} />
      {!data ? (
        <Pending error={result?.error} />
      ) : (
        <>
          {data.latest.length > 0 && (
            <section className="story-topic">
              <h2>同期各任务最近一次运行</h2>
              <ul>
                {data.latest.map((r) => (
                  <li key={r.task}>
                    {tasks[r.task]} · {states[r.status]} · {time(r.startedAt)} UTC
                  </li>
                ))}
              </ul>
            </section>
          )}
          <h2>任务运行记录</h2>
          {!data.tracking ? (
            <p>当前工作区尚未启用运行记录。</p>
          ) : !data.total ? (
            <p>所选条件下暂无运行记录。</p>
          ) : (
            <>
              <p>共 {data.total} 次 · UTC</p>
              <ol className="story-stream">
                {data.runs.map((r) => (
                  <li key={r.id}>
                    <time>{time(r.startedAt)}</time>
                    <div>
                      <strong>{tasks[r.task]}</strong> · {states[r.status]}
                      <p>{r.finishedAt ? '结束 ' + time(r.finishedAt) : '等待结束回执'}</p>
                      <small>
                        {Object.entries(r.counts)
                          .map(([k, v]) => (counts[k] ?? k) + ' ' + v)
                          .join(' · ')}
                      </small>
                    </div>
                  </li>
                ))}
              </ol>
              <Pager offset={offset} more={offset + pageSize < data.total} onChange={setOffset} />
            </>
          )}
          <section className="story-topic">
            <h2>同期每日质检结果</h2>
            {data.daily.length ? (
              <ul>
                {data.daily.map((d) => (
                  <li key={d.day}>
                    {d.day} · {d.status} · {d.overall ?? '暂无评分'}
                  </li>
                ))}
              </ul>
            ) : (
              <p>暂无每日结果</p>
            )}
          </section>
          <section className="story-topic">
            <h2>同期文档消费回执</h2>
            {data.receipts.length ? (
              data.receipts.map((r) => (
                <p key={r.latest}>
                  {r.count} 次 · 最近 {time(r.latest)} UTC
                </p>
              ))
            ) : (
              <p>暂无消费回执</p>
            )}
          </section>
        </>
      )}
      <section>
        <h2>故事线重整日志</h2>
        {!log?.data ? <Pending error={log?.error} /> : !log.data.events.length ? <p>所选时段没有变更</p> :
          <details><summary>查看最近 {log.data.events.length} 条变更</summary><ul>
            {log.data.events.map(e => <li key={e.id}>{time(e.run_at)} · {eventLabels[e.event] ?? e.event} ·
              {e.from_line_label && ` ${e.from_line_label} → `}{e.line_label}
              {e.member_id && ` · ${e.member_id}`} · {eventLabels[e.reason] ?? e.reason}</li>)}
          </ul></details>}
      </section>
    </main>
  );
}
export const RunsPage = () => <WorkspaceBoard view={HistoryView} />;
