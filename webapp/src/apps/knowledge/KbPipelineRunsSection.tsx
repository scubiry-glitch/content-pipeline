// webapp/src/apps/knowledge/KbPipelineRunsSection.tsx
// /kb 运行状况增强：真实流水线运行历史（archive_import / storyline_rebuild / quality_check / self_heal / storyline_reorg）
import React, { useCallback, useEffect, useState } from 'react';
import { knowledgeRequest } from './knowledgeApi';
import { boardUrl, pageSize, type BoardContext } from './OperationsControls';

const TASK_LABELS: Record<string, string> = {
  archive_import: '归档导入',
  storyline_rebuild: '故事线重建',
  quality_check: '质检',
  self_heal: '讨论自愈',
  storyline_reorg: '故事线重整',
};

const STATE_LABELS: Record<string, string> = {
  running: '进行中',
  succeeded: '成功',
  partial: '部分成功',
  failed: '失败',
};

const COUNT_LABELS: Record<string, string> = {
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

interface PipelineRunRow {
  id: string;
  task: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  counts: Record<string, number>;
}

interface PipelineRunsHistory {
  tracking: boolean;
  latest: PipelineRunRow[];
  runs: PipelineRunRow[];
  total: number;
  daily: { day: string; status: string; overall: number | null }[];
  receipts: { count: number; latest: string }[];
}

const cardStyle: React.CSSProperties = {
  border: '1px solid var(--kb-line, #e5e7eb)',
  borderRadius: 10,
  padding: 14,
  background: 'var(--kb-surface, #ffffff)',
};

const inputStyle: React.CSSProperties = {
  padding: '6px 8px',
  borderRadius: 6,
  border: '1px solid var(--kb-line, #d1d5db)',
  background: 'var(--kb-surface, #ffffff)',
  color: 'var(--kb-ink, #111827)',
  fontSize: 13,
};

function fmtTime(value: string): string {
  return value.replace('T', ' ').slice(0, 19);
}

function statusPillStyle(status: string): React.CSSProperties {
  if (status === 'succeeded') {
    return { background: 'var(--kb-sage-soft, #ecfdf5)', color: 'var(--kb-sage, #047857)' };
  }
  if (status === 'failed') {
    return { background: 'var(--kb-rose-soft, #fef2f2)', color: 'var(--kb-rose, #b91c1c)' };
  }
  if (status === 'partial') {
    return { background: 'var(--kb-amber-soft, #fef3c7)', color: 'var(--kb-amber, #b45309)' };
  }
  return { background: 'var(--kb-accent-soft, #eff6ff)', color: 'var(--kb-accent, #1d4ed8)' };
}

export function KbPipelineRunsSection({
  ctx,
  refreshSignal = 0,
}: {
  ctx: BoardContext;
  refreshSignal?: number;
}) {
  const [task, setTask] = useState('');
  const [status, setStatus] = useState('');
  const [days, setDays] = useState(30);
  const [offset, setOffset] = useState(0);
  const [manualTick, setManualTick] = useState(0);

  const [data, setData] = useState<PipelineRunsHistory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    knowledgeRequest<PipelineRunsHistory>(
      boardUrl('runs', ctx, { task, status, days, offset, limit: pageSize }),
      'GET',
      controller.signal,
    )
      .then((res) => {
        if (controller.signal.aborted) return;
        if (!res || ![res.runs, res.latest, res.daily, res.receipts].every(Array.isArray)) {
          throw new Error('运行记录格式不完整，请稍后重试。');
        }
        setData(res);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [ctx, task, status, days, offset, manualTick, refreshSignal]);

  useEffect(() => load(), [load]);

  const hasMore = data ? offset + pageSize < data.total : false;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 18 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ fontSize: 16, margin: 0, color: 'var(--kb-ink, #111827)' }}>流水线运行记录</h2>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <select
            aria-label="按流水线任务筛选"
            value={task}
            onChange={(e) => {
              setTask(e.target.value);
              setOffset(0);
            }}
            style={inputStyle}
          >
            <option value="">全部任务</option>
            {Object.entries(TASK_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
          <select
            aria-label="按运行状态筛选"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setOffset(0);
            }}
            style={inputStyle}
          >
            <option value="">全部状态</option>
            {Object.entries(STATE_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
          <select
            aria-label="运行记录时间范围"
            value={days}
            onChange={(e) => {
              setDays(Number(e.target.value));
              setOffset(0);
            }}
            style={inputStyle}
          >
            {[7, 30, 90, 366].map((d) => (
              <option key={d} value={d}>
                近 {d} 天
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setManualTick((v) => v + 1)}
            style={{ ...inputStyle, cursor: 'pointer', fontWeight: 500 }}
          >
            刷新
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" style={{ fontSize: 13, color: 'var(--kb-rose, #b91c1c)' }}>
          加载流水线运行记录失败：{error}
        </div>
      )}
      {loading && !data && (
        <div style={{ fontSize: 13, color: 'var(--kb-ink-3, #6b7280)' }}>正在加载流水线运行记录…</div>
      )}

      {data && (
        <>
          {data.latest.length > 0 && (
            <section style={cardStyle}>
              <h3 style={{ fontSize: 14, margin: '0 0 10px', color: 'var(--kb-ink, #111827)' }}>
                同期各任务最近一次运行
              </h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
                {data.latest.map((r) => (
                  <div
                    key={r.task}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 8,
                      background: 'var(--kb-surface-2, #f9fafb)',
                      border: '1px solid var(--kb-line-soft, #f3f4f6)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <strong style={{ fontSize: 13, color: 'var(--kb-ink, #111827)' }}>
                        {TASK_LABELS[r.task] ?? r.task}
                      </strong>
                      <span style={{ fontSize: 11, padding: '1px 7px', borderRadius: 999, ...statusPillStyle(r.status) }}>
                        {STATE_LABELS[r.status] ?? r.status}
                      </span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)', marginTop: 6 }}>
                      {fmtTime(r.startedAt)} UTC
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section style={cardStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
              <h3 style={{ fontSize: 14, margin: 0, color: 'var(--kb-ink, #111827)' }}>任务执行明细</h3>
              {data.tracking && (
                <span style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>
                  共 {data.total} 次 · UTC 时间
                </span>
              )}
            </div>

            {!data.tracking ? (
              <div style={{ fontSize: 13, color: 'var(--kb-ink-3, #6b7280)' }}>当前工作区尚未启用运行记录追踪。</div>
            ) : data.runs.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--kb-ink-3, #6b7280)' }}>所选条件下暂无运行记录。</div>
            ) : (
              <>
                <div style={{ overflow: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                    <thead>
                      <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--kb-line, #e5e7eb)', color: 'var(--kb-ink-3, #6b7280)' }}>
                        <th style={{ padding: '7px 8px' }}>任务</th>
                        <th style={{ padding: '7px 8px' }}>状态</th>
                        <th style={{ padding: '7px 8px' }}>开始时间</th>
                        <th style={{ padding: '7px 8px' }}>结束时间</th>
                        <th style={{ padding: '7px 8px' }}>产出统计</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.runs.map((r) => {
                        const entries = Object.entries(r.counts ?? {});
                        return (
                          <tr key={r.id} style={{ borderBottom: '1px solid var(--kb-line-soft, #f3f4f6)' }}>
                            <td style={{ padding: '7px 8px', fontWeight: 600, color: 'var(--kb-ink, #111827)', whiteSpace: 'nowrap' }}>
                              {TASK_LABELS[r.task] ?? r.task}
                            </td>
                            <td style={{ padding: '7px 8px', whiteSpace: 'nowrap' }}>
                              <span style={{ fontSize: 11, padding: '1px 7px', borderRadius: 999, ...statusPillStyle(r.status) }}>
                                {STATE_LABELS[r.status] ?? r.status}
                              </span>
                            </td>
                            <td style={{ padding: '7px 8px', color: 'var(--kb-ink-2, #4b5563)', whiteSpace: 'nowrap' }}>
                              {fmtTime(r.startedAt)}
                            </td>
                            <td style={{ padding: '7px 8px', color: 'var(--kb-ink-3, #6b7280)', whiteSpace: 'nowrap' }}>
                              {r.finishedAt ? fmtTime(r.finishedAt) : '等待结束回执'}
                            </td>
                            <td style={{ padding: '7px 8px' }}>
                              {entries.length === 0 ? (
                                <span style={{ color: 'var(--kb-ink-3, #6b7280)' }}>—</span>
                              ) : (
                                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                                  {entries.map(([k, v]) => (
                                    <span
                                      key={k}
                                      style={{
                                        fontSize: 11,
                                        padding: '1px 6px',
                                        borderRadius: 4,
                                        background: k === 'errors' && v > 0 ? 'var(--kb-rose-soft, #fef2f2)' : 'var(--kb-surface-2, #f3f4f6)',
                                        color: k === 'errors' && v > 0 ? 'var(--kb-rose, #b91c1c)' : 'var(--kb-ink-2, #4b5563)',
                                      }}
                                    >
                                      {COUNT_LABELS[k] ?? k} {v}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {(offset > 0 || hasMore) && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 10, gap: 8 }}>
                    <span style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>
                      第 {Math.floor(offset / pageSize) + 1} 页（{offset + 1}–{Math.min(offset + data.runs.length, data.total)} / {data.total}）
                    </span>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        disabled={offset === 0 || loading}
                        onClick={() => setOffset(Math.max(0, offset - pageSize))}
                        style={{ ...inputStyle, cursor: offset === 0 ? 'default' : 'pointer', opacity: offset === 0 ? 0.5 : 1 }}
                      >
                        上一页
                      </button>
                      <button
                        type="button"
                        disabled={!hasMore || loading}
                        onClick={() => setOffset(offset + pageSize)}
                        style={{ ...inputStyle, cursor: !hasMore ? 'default' : 'pointer', opacity: !hasMore ? 0.5 : 1 }}
                      >
                        下一页
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(280px, 100%), 1fr))', gap: 12 }}>
            <section style={cardStyle}>
              <h3 style={{ fontSize: 14, margin: '0 0 8px', color: 'var(--kb-ink, #111827)' }}>
                同期每日质检结果（{data.daily.length}）
              </h3>
              {data.daily.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>暂无每日结果。</div>
              ) : (
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, maxHeight: 180, overflow: 'auto' }}>
                  {data.daily.map((d) => (
                    <li key={d.day} style={{ margin: '3px 0', color: 'var(--kb-ink-2, #4b5563)' }}>
                      <strong>{d.day}</strong> · {d.status} · {d.overall != null ? `${Math.round(d.overall)} 分` : '暂无评分'}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section style={cardStyle}>
              <h3 style={{ fontSize: 14, margin: '0 0 8px', color: 'var(--kb-ink, #111827)' }}>同期文档消费回执</h3>
              {data.receipts.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>暂无消费回执。</div>
              ) : (
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
                  {data.receipts.map((rc) => (
                    <li key={rc.latest} style={{ margin: '3px 0', color: 'var(--kb-ink-2, #4b5563)' }}>
                      {rc.count} 次 · 最近 {fmtTime(rc.latest)} UTC
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
