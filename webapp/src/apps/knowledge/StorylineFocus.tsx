import { labels } from './focusLabels';
import { useCallback, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ChevronDown, Search } from 'lucide-react';
import { useWorkspaceContext } from '../../shared';
import { meetingTranscriptTurnLink, scopeTopicsLink } from '../../shared/appLinks';
import { localDay } from '../meeting/calendarDay';
import { knowledgeRequest } from './knowledgeApi';
import { useRead } from './useKnowledgeRead';
import './storyline-focus.css';

type View = { view: 'knowledge' | 'meeting'; scopeId?: string; fallback?: ReactNode };
type Point = { at: string; meetingId: string; turn?: number };
type Fact = Point & { kind: string; id: string; text: string; state?: string; owner?: string; due?: string };
type Change = Point & { rel: string; to: string };
type Item = {
  id: string;
  label: string;
  meetings: number;
  latest?: string;
  primary: boolean;
  facts: Fact[];
  events: Change[];
};
const kinds: Record<string, string> = {
  commitment: '承诺',
  decision: '决定',
  question: '问题',
  tension: '分歧',
  judgment: '判断',
  counterfactual: '备选',
  assumption: '假设',
  risk: '风险',
};
const states: Record<string, string> = {
  current: '现行',
  superseded: '已替代',
  on_track: '跟进中',
  at_risk: '有风险',
  slipped: '延期',
  done: '完成',
  cancelled: '取消',
  resolved: '已解决',
  closed: '关闭',
  open: '待解决',
};
const target = (i: Item, e: Change) => i.facts.find((f) => f.kind + ':' + f.id === e.to);
function Thread({
  item,
  expanded,
  toggle,
  planner,
}: {
  item: Item;
  expanded: boolean;
  toggle: () => void;
  planner?: string;
}) {
  const change = item.events[0];
  const headline =
    (change && target(item, change)) ??
    item.facts.find((f) => ['decision', 'commitment', 'question'].includes(f.kind)) ??
    item.facts[0];
  const history = [
    ...item.events.map((e) => ({ ...e, label: labels[e.rel] ?? '跨会变化', text: target(item, e)?.text })),
    ...item.facts.map((f) => ({
      ...f,
      label: [kinds[f.kind], states[f.state ?? '']].filter(Boolean).join(' · '),
      text: [f.text, f.owner, f.due && '截止 ' + localDay(f.due)].filter(Boolean).join(' · '),
    })),
  ].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  return (
    <article className="sf-thread">
      <button type="button" aria-expanded={expanded} onClick={toggle}>
        <span className="sf-meta">
          <span className={change ? 'sf-change' : ''}>{change ? labels[change.rel] : '多场讨论'}</span>
          <span>{item.meetings} 场会议</span>
          {item.latest && <time>{localDay(item.latest)}</time>}
        </span>
        <strong>{item.label}</strong>
        {headline && headline.text !== item.label && <span className="sf-preview">{headline.text}</span>}
        <ChevronDown aria-hidden size={19} />
      </button>
      {expanded && planner && (
        <Link className="sf-plan" to={planner}>
          加入索引规划 ↗
        </Link>
      )}
      {expanded && (
        <ol aria-label="跨会依据">
          {history.map((h, i) => (
            <li key={i}>
              <span className="sf-meta">
                <time>{h.at ? localDay(h.at) : '日期待核'}</time> {h.label}
                <Link to={meetingTranscriptTurnLink(h.meetingId, h.turn)}>
                  {h.turn ? '查看原话' : '来源会议'}
                </Link>
              </span>
              {h.text}
            </li>
          ))}
        </ol>
      )}
    </article>
  );
}

function Result({ items, view, scopeId }: View & { items: Item[] }) {
  const [params, setParams] = useSearchParams();
  const selected = params.get('thread');
  const [all, showAll] = useState(() => items.some((i) => !i.primary && i.id === selected));
  const [query, search] = useState('');
  const [limit, more] = useState(6);
  const primary = items.filter((i) => i.primary);
  const hasMore = items.length > primary.length && primary.length > 0;
  const q = query.trim().toLocaleLowerCase();
  const list = q
    ? items.filter((i) =>
        [i.label, ...i.facts.map((f) => f.text)].some((t) => t.toLocaleLowerCase().includes(q)),
      )
    : all || !primary.length
      ? items
      : primary;
  const index = list.findIndex((i) => i.id === selected);
  if (!items.length) return <p role="status">当前范围暂无可核验的跨会主线。</p>;
  return (
    <>
      <div className="sf-tools">
        {hasMore && (
          <div>
            {[false, true].map((value) => (
              <button
                type="button"
                key={String(value)}
                aria-pressed={all === value}
                onClick={() => {
                  showAll(value);
                  more(6);
                  search('');
                  const next = new URLSearchParams(params);
                  next.delete('thread');
                  setParams(next, { replace: true, preventScrollReset: true });
                }}
              >
                {value ? '全部线索 ' + items.length : '重点 ' + primary.length}
              </button>
            ))}
          </div>
        )}
        <label>
          <Search size={15} aria-hidden />
          <input
            aria-label="搜索全部线索"
            type="search"
            placeholder="搜索全部线索"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              more(6);
            }}
          />
        </label>
      </div>
      {!list.length && <p role="status">没有匹配的线索。</p>}
      {selected && index < 0 && !q && <p role="status">当前列表中没有这条线索。</p>}
      {list.slice(0, Math.max(limit, index + 1)).map((item) => (
        <Thread
          key={item.id}
          item={item}
          expanded={selected === item.id}
          planner={
            view === 'knowledge' && item.id.startsWith('line:')
              ? '/kb/graph?' + new URLSearchParams({ planThread: item.id, ...(scopeId ? { scopeId } : {}) })
              : undefined
          }
          toggle={() => {
            const next = new URLSearchParams(params);
            if (item.id === selected) next.delete('thread');
            else next.set('thread', item.id);
            setParams(next, { replace: true, preventScrollReset: true });
          }}
        />
      ))}
      {list.length > Math.max(limit, index + 1) && (
        <button className="sf-more" type="button" onClick={() => more(Math.max(limit, index + 1) + 6)}>
          查看更多 · 还有 {list.length - Math.max(limit, index + 1)} 条
        </button>
      )}
    </>
  );
}

export function StorylineFocus({ scopeId, view, fallback, heading }: View & { heading?: ReactNode }) {
  const { workspaceId } = useWorkspaceContext();
  const [params] = useSearchParams();
  const [retry, refresh] = useState(0);
  const query = new URLSearchParams({ workspaceId: workspaceId ?? '', ...(scopeId ? { scopeId } : {}) });
  const request = '/knowledge/storylines/focus?' + query;
  const read = useRead(
    useCallback(
      (signal: AbortSignal) => {
        if (!workspaceId || (!scopeId && view === 'meeting')) return Promise.reject(new Error('scope'));
        return knowledgeRequest<{ data: { items: Item[] } }>(request, 'GET', signal);
      },
      [request, retry, view, workspaceId, scopeId],
    ),
  );
  const entries = read?.data?.data.items;
  if (entries?.length === 0 && fallback) return <>{fallback}</>;
  const base =
    view === 'meeting'
      ? scopeTopicsLink(scopeId)
      : '/kb/storylines' + (scopeId ? '?scopeId=' + encodeURIComponent(scopeId) : '');
  const thread = params.get('thread');
  const suffix =
    thread && entries?.some((i) => i.id === thread) ? '&thread=' + encodeURIComponent(thread) : '';
  const execution = base + (base.includes('?') ? '&' : '?') + 'view=execution';
  return (
    <section className="sf-focus">
      <header>
        {heading ?? <h2>{view === 'meeting' ? '跨会议题' : '跨会重点'}</h2>}
        <span>
          {view === 'meeting' ? (
            <>
              <Link to={execution}>执行跟踪</Link> ·{' '}
              <Link
                to={'/kb/graph?' + new URLSearchParams({ view: 'focus', scopeId: scopeId! }) + suffix}
              >
                图谱跨会重点
              </Link>{' '}
              ·{' '}
              <Link to={'/kb/graph?' + new URLSearchParams({ lens: 'discovery', scopeId: scopeId! })}>
                范围内发现
              </Link>{' '}
              · <Link to={scopeTopicsLink(scopeId) + '&view=raw'}>全部原始议题</Link>
            </>
          ) : (
            <Link to={scopeId ? scopeTopicsLink(scopeId) + suffix : '/meeting/library'}>
              {scopeId ? '会议议题' : '会议库'}
            </Link>
          )}
        </span>
      </header>
      <p className="sf-intro">
        只看会议证据，含未归线事项。优先展示有跨会进展，或至少三场独立会议持续讨论且仍有决议、承诺或问题的事项。
      </p>
      {entries ? (
        <Result key={request} items={entries} scopeId={scopeId} view={view} />
      ) : read?.error ? (
        <p role="alert">
          跨会内容暂不可用。 <button onClick={() => refresh(retry + 1)}>重试</button>
        </p>
      ) : (
        <p role="status">正在整理跨会依据…</p>
      )}
    </section>
  );
}
