import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { MomentCard, momentNames, useMomentItems, type Moment } from './MomentDeck';
import './workspace-moments.css';

const filters = { all: '全部', ...momentNames };
type Filter = keyof typeof filters;

function MomentIndex({ items, page, onPage }: { items: Moment[]; page: number; onPage: (page: number) => void }) {
  const list = useRef<HTMLOListElement>(null);
  const prefix = useId();
  useEffect(() => {
    // 只滚动目录，翻笺时不移动正文在页面中的位置。
    const el = list.current;
    const row = el?.children[page] as HTMLElement | undefined;
    if (!el || !row) return;
    const bottom = row.offsetTop + row.offsetHeight;
    if (row.offsetTop < el.scrollTop) el.scrollTop = row.offsetTop;
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
  }, [page]);
  return <ol className="moments-index" aria-label="小笺目录" ref={list}>
    {items.map((item, index) => <li key={item.id}>
      <button type="button" aria-current={page === index ? 'true' : undefined}
        aria-label={'阅读第 ' + (index + 1) + ' 张'} aria-describedby={prefix + item.id} onClick={() => onPage(index)}>
        <span aria-hidden>{String(index + 1).padStart(2, '0')}</span>
        <span id={prefix + item.id}>
          <strong>{item.title || item.quote}</strong>
          <small>{momentNames[item.kind]} · {item.sourceTitle || (item.sourceType === 'meeting' ? '会议' : '文档')}</small>
        </span>
      </button>
    </li>)}
  </ol>;
}

function Archive({ workspaceId, kind }: { workspaceId: string; kind: Filter }) {
  const { items, status, retry, hasMore, loadMore } = useMomentItems(workspaceId, { archive: kind });
  const [page, setPage] = useState(0);
  const card = useRef<HTMLDivElement>(null);
  const nextPage = useRef<number | null>(null);
  useEffect(() => {
    if (status !== 'ready' || nextPage.current === null) return;
    if (items.length > nextPage.current) setPage(nextPage.current);
    nextPage.current = null;
  }, [items.length, status]);
  function readFromIndex(index: number) {
    nextPage.current = null;
    setPage(index);
    if (card.current && card.current.getBoundingClientRect().top < 0) {
      card.current.scrollIntoView({ block: 'start' });
    }
  }

  const requestState = status === 'pending' ? <span role="status">正在读取信笺…</span>
    : status === 'error' ? <span role="alert">暂时无法读取信笺。<button type="button" aria-label="重试" onClick={retry}>重试</button></span>
      : null;
  if (!items.length) {
    if (requestState) return <div className="moments-notice">{requestState}</div>;
    if (kind !== 'all') return <div className="moments-notice" role="status">这个工作区还没有「{filters[kind]}」。</div>;
    return <div className="moments-notice">
      <p>这个工作区还没有信笺。</p>
      <p>小笺在所有工作区自动开启，包括新建的工作区。会议或公开文档里有值得留下的原话时，小笺会出现在这里。</p>
      <div><Link to="/meeting/new">新建会议</Link><Link to="/kb/ingest">上传资料</Link></div>
    </div>;
  }
  return <>
    <div className="moments-count">
      {requestState ?? <>
        <span role="status">{kind === 'all' ? '全部信笺' : filters[kind]} · {hasMore ? '已加载' : '共'} {items.length} 张</span>
        {hasMore && <button type="button" aria-label="加载更早的信笺" onClick={() => {
          nextPage.current = items.length;
          loadMore();
        }}>加载更早的信笺</button>}
      </>}
    </div>
    <div className="moments-open">
      <div className="moment-deck" ref={card}>
        <MomentCard items={items} workspaceId={workspaceId} page={page} onPage={readFromIndex} />
      </div>
      {items.length > 1 && <MomentIndex items={items} page={page} onPage={readFromIndex} />}
    </div>
  </>;
}

function Collection({ workspaceId }: { workspaceId: string }) {
  const [kind, setKind] = useState<Filter>('all');
  return <section aria-label="全部信笺" className="workspace-moments">
    <div className="moments-filters" role="group" aria-label="按文体筛选">
      {(Object.keys(filters) as Filter[]).map(key => <button key={key} type="button"
        aria-label={filters[key]} aria-pressed={kind === key} onClick={() => setKind(key)}>
        {filters[key]}
      </button>)}
    </div>
    <Archive key={kind} workspaceId={workspaceId} kind={kind} />
  </section>;
}

export function WorkspaceMoments() {
  const { user, currentWorkspace } = useAuth();
  if (!user?.id || !currentWorkspace?.id) {
    return <div className="moments-notice">请先<Link to="/settings/workspaces">选择工作区</Link>，再翻阅小笺。</div>;
  }
  return <Collection key={JSON.stringify([user.id, currentWorkspace.id])} workspaceId={currentWorkspace.id} />;
}
