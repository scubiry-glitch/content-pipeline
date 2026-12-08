import { useCallback, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ViewMetaBar, useWorkspaceContext } from '../../shared';
import type { PivotSource } from './knowledgeApi';
import { Pending, useRead } from './useKnowledgeRead';
import {
  storiesApi,
  storyLink,
  sourceLabels,
  type Card,
  type StreamEvent,
  type StoryContext,
} from './storiesApi';
import { StoryView, StoryOverview, DocLink, tabs, type Tab } from './StoryViews';
import { nodeLink } from './NodePages';
import { GoalEditor, MemberEditor } from './StoryEdits';
import { InfographicPanel } from './InfographicPanel';
import { StorylineSummary } from './StorylineSummary';
import './stories.css';
function useStoriesContext() {
  const { workspaceId, loading } = useWorkspaceContext();
  const [params] = useSearchParams();
  const scopeId = params.get('scopeId') || undefined,
    raw = params.get('source'),
    source = raw && Object.hasOwn(sourceLabels, raw) ? (raw as PivotSource) : undefined;
  return {
    loading,
    ctx: useMemo(() => (workspaceId ? { workspaceId, scopeId, source } : null), [workspaceId, scopeId, source]),
  };
}
function TopicCards({ items, ctx, query }: { items: Card[]; ctx: StoryContext; query: string }) {
  const groups = new Map<string, Card[]>();
  for (const item of items) {
    const k = item.topicId ?? '';
    const group = groups.get(k) ?? [];
    group.push(item);
    groups.set(k, group);
  }
  return (
    <>
      {[...groups].map(([key, lines]) => (
        <section className="story-topic" key={key}>
          <h2>{lines[0].topicLabel ?? '未挂议题'}</h2>
          <ul>
            {lines.map((l) => (
              <li key={l.key}>
                <Link to={storyLink(l.key, ctx, query)}>{l.label}</Link>
                <small>
                  {[
                    l.subjectNames.join('、'),
                    l.memberCount + ' 个成员',
                    l.content.qualified ? '内容达标' : '待核对',
                    l.lastAt?.slice(0, 10),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
function Feed({ events, ctx, query }: { events: StreamEvent[]; ctx: StoryContext; query: string }) {
  return (
    <ol className="story-stream">
      {events.map((e) => (
        <li key={e.key}>
          <time>{e.at?.slice(0, 10) ?? '日期未记录'}</time>
          <div>
            {e.kind === 'document' ? <DocLink id={e.id} title={e.title} /> : e.title} · <Link to={nodeLink(e.id,e.kind,ctx.scopeId)}>{sourceLabels[e.kind]}节点</Link>
            <p>
              {e.lines.length
                ? e.lines.map((l) => (
                    <Link key={l.key} to={storyLink(l.key, ctx, query)}>
                      {l.label}
                    </Link>
                  ))
                : '待归属'}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}
function StorySearch({ initial, apply }: { initial: string; apply: (search: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        apply(value.trim());
      }}
    >
      <label>
        搜索 <input type="search" value={value} maxLength={200} onChange={(e) => setValue(e.target.value)} />
      </label>
      <button type="submit">查询</button>
    </form>
  );
}
function List({ ctx }: { ctx: StoryContext }) {
  const [params, setParams] = useSearchParams();
  const stream = params.get('view') === 'stream',
    search = params.get('q') ?? '',
    tier = params.get('tier') ?? '';
  const raw = Number(params.get('page') ?? 1),
    page = Number.isSafeInteger(raw) && raw > 0 && raw < 71582789 ? raw : 1;
  const read = useCallback(
    (s: AbortSignal) => storiesApi.list(ctx, stream, search, tier, (page - 1) * 30, s),
    [ctx, stream, search, tier, page],
  );
  const result = useRead(read),
    data = result?.data?.data;
  function set(k: string, v: string) {
    const next = new URLSearchParams(params);
    if (k !== 'page') next.delete('page');
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next);
  }
  return (
    <>
      <div className="story-tabs">
        {[false, true].map((isFeed) => (
          <button
            type="button"
            key={String(isFeed)}
            aria-label={isFeed ? '时间流' : '专题'}
            aria-pressed={stream === isFeed}
            onClick={() => set('view', isFeed ? 'stream' : '')}
          >
            {isFeed ? '时间流' : '专题'}
          </button>
        ))}
      </div>
      <div className="story-filters">
        <StorySearch key={search} initial={search} apply={(s) => set('q', s)} />
        <label>
          来源类型{' '}
          <select
            aria-label="来源类型"
            value={ctx.source ?? ''}
            onChange={(e) => set('source', e.target.value)}
          >
            <option value="">全部</option>
            {Object.entries(sourceLabels).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          信号等级{' '}
          <select value={tier} onChange={(e) => set('tier', e.target.value)}>
            <option value="">全部</option>
            <option value="high">高</option>
            <option value="mid">中</option>
            <option value="low">低</option>
          </select>
        </label>
      </div>
      {!data ? (
        <Pending error={result?.error} />
      ) : (
        <>
          <div className="story-summary">
            <span>
              共 {data.total} {stream ? '个来源' : '条故事线'}
            </span>
            <ViewMetaBar meta={result!.data!.meta} compact />
          </div>
          {data.items.length === 0 ? (
            <p role="status">当前条件下没有记录。</p>
          ) : stream ? (
            <Feed events={data.items as StreamEvent[]} ctx={ctx} query={params.toString()} />
          ) : (
            <TopicCards items={data.items as Card[]} ctx={ctx} query={params.toString()} />
          )}
          {(data.total > 30 || page > 1) && (
            <nav aria-label="分页">
              <button
                type="button"
                aria-label="上一页"
                disabled={page === 1}
                onClick={() => set('page', String(page - 1))}
              >
                上一页
              </button>
              <span>第 {page} 页</span>
              <button
                type="button"
                aria-label="下一页"
                disabled={page * 30 >= data.total}
                onClick={() => set('page', String(page + 1))}
              >
                下一页
              </button>
            </nav>
          )}
        </>
      )}
    </>
  );
}
export function StoriesPage() {
  const { ctx, loading } = useStoriesContext();
  return (
    <div className="story-page">
      <h1>故事线</h1>
      {loading ? (
        <Pending />
      ) : ctx ? (
        <List key={ctx.workspaceId} ctx={ctx} />
      ) : (
        <p role="status">请选择工作区。</p>
      )}
    </div>
  );
}
function DetailBody({ ctx, lineKey }: { ctx: StoryContext; lineKey: string }) {
  const [params, setParams] = useSearchParams();
  const [revision, setRevision] = useState(0);
  const raw = params.get('tab') ?? '',
    tab = Object.hasOwn(tabs, raw) ? (raw as Tab) : 'overview';
  const read = useCallback((s: AbortSignal) => storiesApi.detail(ctx, lineKey, s), [ctx, lineKey, revision]);
  const result = useRead(read),
    data = result?.data?.data;
  const back = new URLSearchParams(params);
  back.delete('tab');
  function selectTab(t: Tab) {
    const next = new URLSearchParams(params);
    next.set('tab', t);
    setParams(next);
  }
  const reload = () => setRevision((r) => r + 1);
  return (
    <>
      <Link to={'/knowledge/storylines' + (back.size ? '?' + back : '')}>返回故事线列表</Link>
      {!data ? (
        <Pending error={result?.error} />
      ) : (
        <>
          <h1>{data.label}</h1>
          <ViewMetaBar meta={result!.data!.meta} compact />
          <nav className="story-tabs" aria-label="故事线详情视图">
            {Object.entries(tabs).map(([k, label]) => (
              <button
                type="button"
                aria-label={label}
                aria-pressed={tab === k}
                onClick={() => selectTab(k as Tab)}
                key={k}
              >
                {label}
              </button>
            ))}
          </nav>
          <section aria-label={tabs[tab] + '内容'}>
            {tab === 'overview' ? (
              <>
                <StoryOverview data={data} />
                <GoalEditor data={data} ctx={ctx} reload={reload} />
                <StorylineSummary ctx={ctx} lineKey={lineKey} />
              </>
            ) : tab === 'infographic' ? (
              <InfographicPanel ctx={ctx} lineKey={lineKey} members={data.members} />
            ) : tab === 'members' ? (
              <MemberEditor data={data} ctx={ctx} reload={reload} />
            ) : (
              <StoryView data={data} ctx={ctx} tab={tab} />
            )}
          </section>
        </>
      )}
    </>
  );
}
export function StoryDetailPage() {
  const { ctx, loading } = useStoriesContext();
  const { key } = useParams();
  return (
    <div className="story-page">
      {loading ? (
        <Pending />
      ) : ctx && key ? (
        <DetailBody key={JSON.stringify([ctx, key])} ctx={ctx} lineKey={key} />
      ) : (
        <p role="status">请选择工作区。</p>
      )}
    </div>
  );
}
