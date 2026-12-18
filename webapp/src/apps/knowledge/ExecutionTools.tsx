import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';

type Props = {
  knowledge: boolean;
  previous: URLSearchParams;
  since: string;
  source: string | null;
  page: number;
  total?: number;
  change: (field: string, value: string) => void;
  reload: () => void;
};

export function ExecutionTools({ knowledge, previous, since, source, page, total, change, reload }: Props) {
  const filters = (
    <div className="sl-tools">
      <label>
        <span>{knowledge ? '起始日期' : '从'}</span>{' '}
        <input aria-label="起始日期" title="从这一天起看变化" type="date" value={since}
          onChange={e => change('since', e.target.value)} />
        {!knowledge && ' 看变化'}
      </label>
      <select aria-label="来源" value={source ?? ''} onChange={e => change('source', e.target.value)}>
        <option value="">全部可见来源</option>
        <option value="meeting">仅会议</option>
        <option value="meeting_question">会议问题</option>
        <option value="meeting_signal">会议信号</option>
        <option value="document">文档</option>
        <option value="discussion">讨论</option>
      </select>
    </div>
  );
  if (!knowledge) return (
    <>
      <header><h2>故事线 · 执行跟踪</h2><Link to={'?' + previous}>原始议题</Link></header>
      {filters}
    </>
  );
  const pages = Math.max(page + 1, Math.ceil((total ?? 0) / 20));
  return (
    <header>
      <h2 tabIndex={-1}>跨线跟进</h2>
      <div className="exec-toolbar">
        {filters}
        <button type="button" aria-label="重新读取故事线" title="刷新" onClick={reload} disabled={total == null}>
          <RefreshCw size={15} aria-hidden />
        </button>
      </div>
      {pages > 1 && (
        <div className="exec-pages" role="group" aria-label="故事线分页">
          <button aria-label="上一页" disabled={!page} onClick={() => change('boardPage', String(page - 1))}>
            <ChevronLeft size={16} aria-hidden />
          </button>
          <span>{page + 1} / {pages}</span>
          <button aria-label="下一页" disabled={page + 1 >= pages} onClick={() => change('boardPage', String(page + 1))}>
            <ChevronRight size={16} aria-hidden />
          </button>
        </div>
      )}
    </header>
  );
}
