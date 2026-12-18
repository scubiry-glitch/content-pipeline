import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { StoryContext } from './storiesApi';
import { knowledgeRequest } from './knowledgeApi';
import { Card, type Line } from './StorylineBoard';

type Result = { line: Line | null } | { choices: string[] };
type Props = { context: StoryContext; lineKey: string; onSelect: (key: string) => void };

export function LineExecution({ context, lineKey, onSelect }: Props) {
  const [params, setParams] = useSearchParams();
  const since = params.get('since') ?? '';
  const filters = new URLSearchParams();
  if (context.scopeId) filters.set('scopeId', context.scopeId);
  if (context.source) filters.set('source', context.source);
  const query = new URLSearchParams(filters);
  query.set('workspaceId', context.workspaceId);
  if (/^\d{4}-\d{2}-\d{2}$/.test(since) && Number.isFinite(Date.parse(since))) {
    filters.set('since', since);
    query.set('since', new Date(since).toISOString());
  }
  const request = '/knowledge/storylines/' + encodeURIComponent(lineKey) + '/execution?' + query;
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ request: string; data?: Result }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    knowledgeRequest<{ data: Result }>(request, 'GET', signal).then(({ data }) => {
      if (signal.aborted) return;
      if ('line' in data && data.line && data.line.key !== lineKey) throw new Error('故事线已变化');
      setResult({ request, data });
    }).catch(() => { if (!signal.aborted) setResult({ request }); });
    return () => controller.abort();
  }, [lineKey, request, retry]);
  const data = result?.data;
  return (
    <div className="sl-board exec-board kb-line-execution">
      <div className="sl-tools">
        <label>从 <input type="date" value={since} aria-label="起始日期" onChange={e => {
          const next = new URLSearchParams(params);
          if (e.target.value) next.set('since', e.target.value);
          else next.delete('since');
          setParams(next);
        }} /> 看变化</label>
        <Link to={'/ceo/external/library/execution' + (filters.size ? '?' + filters : '')}>查看跨线账本</Link>
      </div>
      {result?.request !== request ? <p role="status">正在读取本线执行记录…</p>
        : !data ? <p role="alert">本线执行记录读取失败。<button onClick={() => {
          setResult(undefined);
          setRetry(n => n + 1);
        }}>重试</button></p>
        : 'choices' in data ? <p role="status">原故事线已拆分，请选择
          {data.choices.map((key, index) => <button key={key} onClick={() => onSelect(key)}>分支 {index + 1}</button>)}
        </p>
        : !data.line ? <p role="status">本线暂无可见执行记录。</p>
        : <Card line={data.line} view="knowledge" anchor={{}} embedded />}
    </div>
  );
}
