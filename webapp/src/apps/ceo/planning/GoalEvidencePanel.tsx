import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ViewMetaBar } from '../../../shared/ViewMetaBar';
import { nodeLink, storyLink } from '../../../shared/appLinks';
import { ceoPlanningApi, type GoalSection } from './planningApi';
import './agenda.css';

const sections = { goals: '故事线目标', tensions: '未解张力', facts: '待核查事实' };
const statusLabels: Record<string, string> = {
  active: '近期活跃',
  stable: '稳定',
  dirty: '归属待整理',
  split_review: '疑似拆分',
  new: '新线',
  archived: '已归档',
  anchor_candidate: '路由候选',
  okr_candidate: 'OKR 候选',
};
type Props = { workspaceId: string; scopeId: string | null };
export function GoalEvidencePanel(props: Props) {
  return <Board key={props.workspaceId + '/' + (props.scopeId ?? '')} {...props} />;
}
function Board({ workspaceId, scopeId }: Props) {
  const [section, setSection] = useState<GoalSection>('goals'),
    [dimension, setDimension] = useState(''),
    [allTensions, setAllTensions] = useState(false),
    [offset, setOffset] = useState(0),
    [retry, setRetry] = useState(0);
  const key = JSON.stringify([workspaceId, scopeId, section, dimension, allTensions, offset, retry]);
  type Result = Awaited<ReturnType<typeof ceoPlanningApi.goalBoard>>;
  const [result, setResult] = useState<{ key: string; value?: Result; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    ceoPlanningApi
      .goalBoard(workspaceId, scopeId, section, dimension, allTensions, offset, controller.signal)
      .then(
        (value) => {
          if (!controller.signal.aborted) setResult({ key, value });
        },
        (e) => {
          if (!controller.signal.aborted) setResult({ key, error: e instanceof Error ? e.message : String(e) });
        },
      );
    return () => controller.abort();
  }, [workspaceId, scopeId, section, dimension, allTensions, offset, retry, key]);
  const current = result?.key === key ? result : undefined,
    data = current?.value?.data,
    summary = data?.summary;
  return (
    <section className="planning-agenda" aria-label="目标看板">
      <h2>目标看板</h2>
      {summary && (
        <p>
          范围内共 {summary.lines} 条故事线，{summary.confirmed} 个已确认目标，{summary.highTensions}{' '}
          条未解高张力，{summary.pendingFacts} 条待核查事实
        </p>
      )}
      <div className="plan-controls">
        {(Object.keys(sections) as GoalSection[]).map((s) => (
          <button
            key={s}
            aria-label={sections[s]}
            aria-pressed={section === s}
            onClick={() => {
              setSection(s);
              setOffset(0);
            }}
          >
            {sections[s]}
          </button>
        ))}
        <label>
          维度{' '}
          <select
            aria-label="筛选目标维度"
            value={dimension}
            onChange={(e) => {
              setDimension(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">全部维度</option>
            {['战略', '战术', '策略', '沟通', '洞察', '其他'].map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </label>
        {section === 'tensions' && (
          <label>
            <input
              type="checkbox"
              checked={allTensions}
              onChange={(e) => {
                setAllTensions(e.target.checked);
                setOffset(0);
              }}
            />{' '}
            包含中低及未标注强度
          </label>
        )}
      </div>
      {current?.error ? (
        <p role="alert">
          {current.error} <button onClick={() => setRetry((v) => v + 1)}>重试</button>
        </p>
      ) : !data ? (
        <p role="status">加载目标看板…</p>
      ) : (
        <>
          <div className="plan-group">
            {section === 'goals' ? (
              <ul>
                {data.goals.map((g) => (
                  <li key={g.key}>
                    <Link to={storyLink(g.key, { scopeId: scopeId ?? undefined })}>{g.label}</Link> ·{' '}
                    {g.dimensions.join('、')} {g.subjects.join('、')}
                    <div>
                      {g.goal ? (g.confirmed ? '已确认目标 · ' : '建议目标 · ') + g.goal : '待确定目标'}
                    </div>
                    <div>
                      {statusLabels[g.status] ?? g.status} · {g.members} 个证据节点
                      {g.lastAt && ' · 最近进展 ' + g.lastAt.slice(0, 10)}
                    </div>
                    {(g.highTensions > 0 || g.pendingFacts > 0 || g.riskAlerts.length > 0) && (
                      <div>
                        {[
                          ...(g.highTensions ? [g.highTensions + ' 条未解高张力'] : []),
                          ...(g.pendingFacts ? [g.pendingFacts + ' 条待核查事实'] : []),
                          ...g.riskAlerts,
                        ].join(' · ')}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <ul>
                {data.items.map((item, i) => (
                  <li key={item.node.kind + item.node.id + i}>
                    {item.text}
                    <div>
                      {item.status}
                      {section === 'tensions' && ' · 强度 ' + item.intensity}
                      {item.evidence && ' · ' + item.evidence}
                    </div>
                    <Link to={nodeLink(item.node.id, item.node.kind, scopeId ?? undefined)}>
                      {item.node.title}
                    </Link>{' '}
                    · {item.dimensions.join('、')}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {!data.total && (
            <p>
              {section === 'goals'
                ? '当前范围暂无目标故事线'
                : section === 'facts'
                  ? '当前范围暂无待核查事实'
                  : '当前筛选暂无未解张力'}
            </p>
          )}
          {data.total > data.limit && (
            <nav className="plan-controls" aria-label="目标看板分页">
              <button disabled={!offset} onClick={() => setOffset(Math.max(0, offset - data.limit))}>
                上一页
              </button>
              <span>
                {offset + 1}–{Math.min(offset + data.limit, data.total)} / {data.total}
              </span>
              <button
                aria-label="下一页"
                disabled={offset + data.limit >= data.total}
                onClick={() => setOffset(offset + data.limit)}
              >
                下一页
              </button>
            </nav>
          )}
          <ViewMetaBar compact meta={current?.value?.meta} />
        </>
      )}
    </section>
  );
}
