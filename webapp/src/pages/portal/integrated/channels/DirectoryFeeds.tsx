import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import client from '../../../../api/client';
import { STATUS_MAP, type Task } from '../../../../types';

type Scope = { workspaceId: string };
type ExpertStats = {
  total: number; seniors: number; domains: number;
  byDomain: Record<string, { name: string; count: number }>;
};
type Match = { id: string; name: string; title: string; domain: string };
type Result<T> = { status: string; data: T };
type Entry = Pick<Task, 'id' | 'topic' | 'status' | 'progress' | 'is_hidden'>;

export function useDirectory<T>(read: (signal: AbortSignal) => Promise<T>) {
  const [data, setData] = useState<T>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    read(signal).then(value => {
      if (!signal.aborted) setData(value);
    }).catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [read, attempt]);
  const retry = () => { setFailed(false); setAttempt(n => n + 1); };
  const notice = failed
    ? <p className="desk-muted" role="status">暂时无法读取。<button type="button" onClick={retry}>重试</button></p>
    : !data && <p className="desk-muted" role="status">正在读取…</p>;
  return { data, notice };
}

// 统计与讨论匹配使用登录会话的可见目录。旧版全量名录没有工作区过滤。
// 发起研讨页按议题和人选预填，正式发起前仍由用户补充背景并确认人选。
export const debateLink = (topic: string, experts: string[]) =>
  '/expert-debate?' + new URLSearchParams({ topic: topic.trim(), experts: experts.join(',') });

async function readStats(signal: AbortSignal) {
  const { status, data } = await client.get<never, Result<ExpertStats>>('/expert-library/stats', { signal });
  if (status !== 'success' || !data || ![data.total, data.seniors, data.domains].every(Number.isFinite)) {
    throw Error('专家统计暂不可用');
  }
  return data;
}

function ExpertDirectory() {
  const { data: stats, notice } = useDirectory(readStats);
  const [text, setText] = useState('');
  const [matches, setMatches] = useState<Match[] | 'loading' | 'error'>();
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function find(event: FormEvent) {
    event.preventDefault();
    if (!text.trim() || matches === 'loading') return;
    const controller = new AbortController();
    pending.current = controller;
    setMatches('loading');
    try {
      // 仅用户提交时触发本地词表匹配，传 text 而非生产任务的 topic。
      const { status, data } = await client.post<never, Result<Match[]>>(
        '/expert-library/match', { text: text.trim(), topK: 3 }, { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (status !== 'success' || !Array.isArray(data)) throw Error('匹配失败');
      setMatches(data.filter(m => typeof m?.id === 'string' && m.id && typeof m.name === 'string' && m.name));
    } catch {
      if (!controller.signal.aborted) setMatches('error');
    }
  }

  const popular = Object.values(stats?.byDomain ?? {}).filter(d => d?.name && d.count > 0)
    .sort((a, b) => b.count - a.count).slice(0, 4);
  return <section className="channel-section">
    <div className="desk-heading">
      <h2>按议题找顾问</h2>
      {Array.isArray(matches) && matches.length >= 2 && <span className="channel-links">
        <Link to={'/expert-comparison?' + new URLSearchParams({ experts: matches.map(m => m.id).join(',') })}>对比人选</Link>
        <Link to={debateLink(text, matches.map(m => m.id))}>请他们研讨</Link>
      </span>}
    </div>
    {notice}
    {stats && <div className="channel-stats">
      <span><b>{stats.total}</b> 位顾问</span>
      <span><b>{stats.seniors}</b> 位特级专家</span>
      <span><b>{stats.domains}</b> 个领域</span>
    </div>}
    <form className="channel-form" onSubmit={find}>
      <input aria-label="想讨论的议题" value={text} type="search" maxLength={300}
        placeholder="例如，如何提高品牌复购率？" onChange={e => {
          pending.current?.abort();
          setMatches(undefined);
          setText(e.target.value);
        }} />
      <button type="submit" disabled={!text.trim() || matches === 'loading'}>{matches === 'error' ? '重试' : '匹配顾问'}</button>
    </form>
    {matches === undefined && popular.length > 0 &&
      <p className="desk-muted">顾问较多的领域　{popular.map(d => d.name).join('、')}</p>}
    {matches === 'loading' && <p className="desk-muted" role="status">正在匹配…</p>}
    {matches === 'error' && <p className="desk-muted" role="status">匹配失败，请重试。</p>}
    {Array.isArray(matches) && (matches.length ? <div className="channel-list">
      {matches.map(m => <div className="channel-row" key={m.id}>
        <small>{m.domain || '顾问'}</small>
        <strong><Link to={'/expert-admin/' + encodeURIComponent(m.id)}>{m.name}</Link>{m.title && <small> · {m.title}</small>}</strong>
        <Link className="channel-invite" to={debateLink(text, [m.id])}>请他参与</Link>
      </div>)}
    </div> : <p className="desk-muted" role="status">未找到合适的顾问，试试更具体的领域或关键词。</p>)}
  </section>;
}

async function readTasks(signal: AbortSignal) {
  const result = await client.get<never, { items: Entry[] }>('/production', { params: { limit: 8 }, signal });
  if (!Array.isArray(result?.items)) throw Error('任务列表暂不可用');
  return result.items.filter(t => !t?.is_hidden && typeof t?.id === 'string' && t.id && typeof t.topic === 'string');
}

const stages: Partial<Record<Entry['status'], string>> = {
  planning: 'planning', outline_pending: 'planning', researching: 'research', writing: 'writing', reviewing: 'reviews',
};

function StudioDirectory() {
  const { data: tasks, notice } = useDirectory(readTasks);
  return <section className="channel-section">
    <div className="desk-heading">
      <h2>最近任务</h2>
      <Link to="/tasks" state={{ createTask: true }}>新建任务</Link>
    </div>
    {notice}
    {tasks && (tasks.length ? <div className="channel-list">
      {tasks.map(task => (
        <Link key={task.id} className="channel-row"
          to={'/tasks/' + encodeURIComponent(task.id) + '/' + (stages[task.status] || 'overview')}>
          <small>{STATUS_MAP[task.status]?.text || '查看任务'}</small>
          <strong>{task.topic.trim() || '未命名任务'}</strong>
          <span>{Number.isFinite(task.progress) ? Math.round(Math.max(0, Math.min(100, task.progress))) + '%' : '查看进度'}</span>
        </Link>
      ))}
    </div> : <p className="desk-muted">暂无可见任务，可以从一个选题开始。</p>)}
  </section>;
}

export function ExpertBody({ workspaceId }: Scope) {
  return workspaceId ? <ExpertDirectory key={workspaceId} /> : null;
}

export function StudioBody({ workspaceId }: Scope) {
  return workspaceId ? <StudioDirectory key={workspaceId} /> : null;
}
