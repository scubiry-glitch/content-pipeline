// 入口状态一律随 URL 走，便于从证据页返回同一条线、同一组筛选。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { useWorkspaceContext } from '../../shared';
import { useIsMobile } from '../../shared/useIsMobile';
import { isSourceKind, sourceKindLabel } from './sourceKinds';
import { storiesApi, type Card, type StoryContext } from './storiesApi';
import { StorylineIndexTree } from './StorylineIndexTree';
import { StorylineReader } from './StorylineReader';
import './storyline-workspace.css';

/** 保留旧链接携带的主体、项目、来源和搜索结果，折算已经合并的页签。 */
export function StorylineDeepLinkRedirect() {
  const { id } = useParams<{ id: string }>();
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  if (id) next.set('line', id);
  const tab = next.get('tab');
  if (tab === 'members' || tab === 'relatedDocs') next.set('tab', 'evidence');
  else if (tab === 'fiveW2H' || tab === 'consensus' || tab === 'factCheck') next.set('tab', 'analysis');
  else if (tab !== 'analysis' && tab !== 'evidence') next.delete('tab');
  return <Navigate to={next.size ? `/kb/storylines?${next}` : '/kb/storylines'} replace />;
}

export function StorylineWorkspace() {
  const { workspaceId } = useWorkspaceContext();
  const [params] = useSearchParams();
  const scopeId = params.get('scopeId') || undefined;
  const rawSource = params.get('source');
  const source = isSourceKind(rawSource) ? rawSource : undefined;
  const context = useMemo(() => ({ workspaceId, scopeId, source }), [workspaceId, scopeId, source]);
  if (!workspaceId) return <p role="status">请选择工作区。</p>;
  // 工作区或数据范围改变时，旧索引和旧详情不能继续留在页面上。
  return <StorylineBrowser key={JSON.stringify(context)} context={context} />;
}

function StorylineBrowser({ context }: { context: StoryContext }) {
  const [params, setParams] = useSearchParams();
  const selectedKey = params.get('line');
  const query = params.get('q')?.trim() ?? '';
  const narrow = useIsMobile(860);
  const [cards, setCards] = useState<Card[] | null>(null);
  const [error, setError] = useState(false);
  const [revision, refresh] = useState(0);
  const detailRef = useRef<HTMLDivElement>(null);
  const indexRef = useRef<HTMLElement>(null);
  const indexPosition = useRef<{ query: string; top: number; key: string } | null>(null);
  const [indexCollapsed, setIndexCollapsed] = useState(() => {
    try {
      return localStorage.getItem('kb_index_collapsed') === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError(false);
    async function load() {
      const all: Card[] = [];
      for (let offset = 0; ; offset += 30) {
        const res = await storiesApi.list(context, false, '', '', offset, signal);
        if (signal.aborted) return;
        const items = res.data.items as Card[];
        all.push(...items);
        if (items.length === 0 || all.length >= (res.data.total ?? all.length)) break;
      }
      setCards(all);
    }
    load().catch(() => { if (!signal.aborted) setError(true); });
    return () => controller.abort();
  }, [context, revision]);

  // 与故事线检索接口保持一致，复用索引已加载的卡片，避免每次输入都重新拉整棵树。
  const filtered = useMemo(() => {
    if (!cards || !query) return cards ?? [];
    const q = query.toLocaleLowerCase();
    return cards.filter((c) => [c.label, c.topicLabel ?? '', ...c.subjectNames]
      .some((label) => label.toLocaleLowerCase().includes(q)));
  }, [cards, query]);

  // 桌面默认展开结果中证据最多的一条。窄屏无 line 时先看索引。
  useEffect(() => {
    if (selectedKey || narrow || !filtered.length) return;
    const top = filtered.reduce((a, b) => b.memberCount > a.memberCount ? b : a);
    const next = new URLSearchParams(params);
    next.set('line', top.key);
    setParams(next, { replace: true });
  }, [filtered, narrow, selectedKey, params, setParams]);

  const card = filtered.find((c) => c.key === selectedKey);
  const selectLine = (key: string) => {
    // 仅记住本次索引 → 详情。切换工作区、项目或来源会重建浏览器并丢弃位置。
    if (narrow && !card) indexPosition.current = { query, top: window.scrollY, key };
    const next = new URLSearchParams(params);
    if (!filtered.some((item) => item.key === key)) next.delete('q');
    next.set('line', key);
    next.delete('tab');
    setParams(next);
  };

  const clear = (field: 'q' | 'source' | 'line') => {
    const next = new URLSearchParams(params);
    next.delete(field);
    if (field === 'line') next.delete('tab');
    setParams(next);
  };

  useLayoutEffect(() => {
    const saved = indexPosition.current;
    if (!narrow || saved?.query !== query) indexPosition.current = null;
    if (!narrow) return;
    if (card) {
      detailRef.current?.focus({ preventScroll: true });
      detailRef.current?.scrollIntoView({ block: 'start' });
    } else if (saved) {
      indexPosition.current = null;
      if (saved.query === query) {
        const entries = indexRef.current?.querySelectorAll<HTMLButtonElement>('[data-story-key]');
        Array.from(entries ?? []).find(row => row.dataset.storyKey === saved.key)?.focus({ preventScroll: true });
      }
      window.scrollTo({ top: saved.query === query ? saved.top : 0, behavior: 'instant' });
    }
  }, [narrow, card, query]);
  const collapsed = !narrow && indexCollapsed && !query && !!card;
  const showIndex = !narrow || !card;
  const toggleIndex = () => {
    setIndexCollapsed(!indexCollapsed);
    try {
      localStorage.setItem('kb_index_collapsed', indexCollapsed ? '0' : '1');
    } catch { /* 无本地存储时仅在当前页面生效 */ }
  };

  if (error) {
    return <div className="kb-story-message" role="alert">故事线加载失败。
      <button type="button" onClick={() => refresh((v) => v + 1)}>重试</button>
    </div>;
  }
  if (!cards) return <p className="kb-story-message" role="status">正在加载故事线…</p>;

  return (
    <div className="kb-fill kb-story-browser" data-collapsed={collapsed} data-single={narrow || !card}>
      {showIndex && (
        <aside ref={indexRef} aria-label="故事线索引" className="kb-story-index">
          {collapsed ? (
            <button type="button" className="kb-story-collapse" onClick={toggleIndex} aria-label="展开故事线索引">
              <PanelLeftOpen size={17} aria-hidden="true" />索引
            </button>
          ) : (
            <>
              <div className="kb-story-index-head">
                <div className="kb-story-index-title">
                  <strong>故事线</strong>
                  <span aria-live="polite">{filtered.length} 条</span>
                  {!narrow && card && !query && (
                    <button type="button" onClick={toggleIndex} aria-label="收起故事线索引" title="收起故事线索引">
                      <PanelLeftClose size={17} aria-hidden="true" />
                    </button>
                  )}
                </div>
                {query && (
                  <button className="kb-story-filter" onClick={() => clear('q')} aria-label="清除故事线搜索" type="button">
                    <span>{query}</span> <X size={14} aria-hidden="true" />
                  </button>
                )}
                {context.source && (
                  <button className="kb-story-filter" onClick={() => clear('source')} aria-label="清除来源筛选" type="button">
                    {sourceKindLabel(context.source)} <X size={14} aria-hidden="true" />
                  </button>
                )}
              </div>
              {selectedKey && !card && (
                <p className="kb-story-message" role="status">当前范围内找不到所选故事线，请重新选择。</p>
              )}
              {filtered.length ? (
                <StorylineIndexTree cards={filtered} selectedKey={selectedKey ?? ''} onSelect={selectLine} />
              ) : (
                <p className="kb-story-message" role="status">
                  {query || context.source ? '没有匹配的故事线，试试其他关键词或清除筛选。' : '当前范围暂无故事线。'}
                </p>
              )}
            </>
          )}
        </aside>
      )}
      {card && (
        <div role="region" ref={detailRef} tabIndex={-1} aria-label="故事线详情" className="kb-story-detail">
          {narrow && (
            <button type="button" aria-label="返回故事线索引" className="kb-story-back" onClick={() => clear('line')}>
              <ArrowLeft size={16} aria-hidden="true" /> 返回索引
            </button>
          )}
          <StorylineReader key={card.key} card={card} context={context} onSelect={selectLine} />
        </div>
      )}
    </div>
  );
}
