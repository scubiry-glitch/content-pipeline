import { AngleActions } from './AngleActions';
import { graphAngleHref } from './angleApi';
import { AngleEvidence, AnglePreviewBar } from './AngleTabs';
import { ContentSkeleton } from '../../shared/LoadingFrame';
import { StorylineFocus } from './StorylineFocus';
import { discoveryRedirect, graphHref, storylineView } from './storylineNavigation';
// 入口状态一律随 URL 走，便于从证据页返回同一条线、同一组筛选。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { useWorkspaceContext, WorkspaceAccessNotice } from '../../shared';
import { useIsMobile } from '../../shared/useIsMobile';
import { isSourceKind, sourceKindLabel } from './sourceKinds';
import type { StoryContext } from './storiesApi';
import { useStorylineIndex } from './useStorylineIndex';
import { perspectiveSummary, DiscoveryFilter } from './StorylinePerspectives';
import { ReadingList, type ReadingReview } from './ReadingList';
import { StorylineIndexTree } from './StorylineIndexTree';
import { spineMode } from './SpineViews';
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
  else if (tab !== 'analysis' && tab !== 'evidence' && tab !== 'execution') next.delete('tab');
  return <Navigate to={next.size ? `/kb/storylines?${next}` : '/kb/storylines'} replace />;
}

export function StorylineWorkspace() {
  const { workspaceId } = useWorkspaceContext();
  const [params] = useSearchParams();
  const scopeId = params.get('scopeId') || undefined;
  const rawSource = params.get('source');
  const source = isSourceKind(rawSource) ? rawSource : undefined;
  const angle = params.has('angle') ? params.get('angle') || 'invalid' : undefined;
  const graph = useLocation().pathname.replace(/\/$/, '') === '/kb/graph';
  const rawLens = params.get('lens'), rawBasis = params.get('basis');
  // 索引为空、从旧链接打开未入索引的线时，都不能让服务端自动切换目录。
  const discoveryLens = rawLens === 'discovery' || rawLens === 'leads' ? rawLens : 'reading';
  const lens = angle ? undefined : graph ? discoveryLens : 'index';
  const basis = lens === 'discovery' && (rawBasis === 'change' || rawBasis === 'recurring') ? rawBasis : undefined;
  const context = useMemo<StoryContext>(() => ({ workspaceId, scopeId, source, lens, basis, angle }),
    [workspaceId, scopeId, source, lens, basis, angle]);
  if(angle&&(!/^[0-9a-f]{64}$/.test(angle)||(rawSource&&!source)))return <p role="alert">视角或来源不可用。</p>;
  if (!workspaceId) return <p role="status">请选择工作区。</p>;
  const view = storylineView(params);
  const redirect = !graph && discoveryRedirect(params);
  if (redirect) return <Navigate replace to={redirect} />;
  if (view === 'focus') return (
    <StorylineFocus view="knowledge" scopeId={scopeId} heading={<DiscoveryFilter lens="focus" />} />
  );
  if (view === 'execution') {
    const next = new URLSearchParams(params);
    next.delete('view');
    if (!next.get('line') || rawSource === 'meeting')
      return <Navigate replace to={'/ceo/external/library/execution?' + next} />;
    next.delete('boardPage');
    next.set('tab', 'execution');
    return <Navigate replace to={'/kb/storylines?' + next} />;
  }
  // 工作区或数据范围改变时，旧索引和旧详情不能继续留在页面上。
  return <>
    {graph && angle && <AnglePreviewBar key={JSON.stringify(context)} ctx={context} current={angle} />}
    <StorylineBrowser key={JSON.stringify([context, params.get('q')?.trim()])} context={context} graph={graph} />
  </>;
}

function StorylineBrowser({ context, graph }: { context: StoryContext; graph: boolean }) {
  const [params, setParams] = useSearchParams();
  const selectedKey = params.get('line');
  const query = params.get('q')?.trim() ?? '';
  const narrow = useIsMobile(860);
  const { page, loading, error, more, retry } = useStorylineIndex(context, query, selectedKey);
  const cards = page?.cards;
  const [reviews, setReviews] = useState(new Map<string, ReadingReview>());
  const aggregated=page?.angle?.kind==='bundle'||(!!page?.workbench && page.angle?.kind==='business');
  useEffect(() => {
    if (selectedKey && selectedKey === page?.first && page.resolvedKey && page.resolvedKey !== selectedKey) {
      const next = new URLSearchParams(params);
      next.set('line', page.resolvedKey);
      setParams(next, { replace: true });
    }
  }, [selectedKey, page, params, setParams]);
  const backRef = useRef<HTMLButtonElement>(null);
  const indexRef = useRef<HTMLElement>(null);
  const indexPosition = useRef<{ query: string; top: number; key: string } | null>(null);
  const [indexCollapsed, setIndexCollapsed] = useState(() => {
    // 发现列表包含前后依据及对读入口，不能沿用阅读索引的收起偏好。
    if (graph) return false;
    try {
      return localStorage.getItem('kb_index_collapsed') === '1';
    } catch {
      return false;
    }
  });

  // 桌面尊重视角排序，搜索时展示证据最多的一条。窄屏无 line 时先看目录。
  useEffect(() => {
    if (selectedKey || (narrow&&!aggregated) || !cards?.length) return;
    const top = page?.lens || page?.angle ? cards[0] : cards.reduce((a, b) => b.memberCount > a.memberCount ? b : a);
    const next = new URLSearchParams(params);
    next.set('line', top.key);
    setParams(next, { replace: true });
  }, [cards, narrow, selectedKey, params, setParams, page?.lens, aggregated]);

  const card = cards?.find((c) => c.key === selectedKey) ??
    (page?.outside?.key === selectedKey ? page?.outside : undefined);
  const selectLine = (key: string) => {
    // 仅记住本次索引 → 详情。切换工作区、项目或来源会重建浏览器并丢弃位置。
    if (narrow && !card) indexPosition.current = { query, top: window.scrollY, key };
    const next = new URLSearchParams(params);
    if (!cards?.some((item) => item.key === key)) next.delete('q');
    next.set('line', key);
    if (next.get('tab') !== 'execution') next.delete('tab');
    if (!spineMode(next.get('view'))) next.delete('view');
    for (const field of ['issue', 'ledger', 'version']) next.delete(field);
    setParams(next);
  };

  const clear = (field: 'q' | 'source' | 'line') => {
    const next = new URLSearchParams(params);
    next.delete(field);
    if (field === 'line') for (const key of ['tab', 'issue', 'ledger', 'version', 'view']) next.delete(key);
    setParams(next);
  };

  useLayoutEffect(() => {
    const saved = indexPosition.current;
    if (!narrow || saved?.query !== query) indexPosition.current = null;
    if (!narrow) return;
    if (card) {
      backRef.current?.focus({ preventScroll: true });
      backRef.current?.scrollIntoView({ block: 'start' });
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
  const showIndex = !card || (!narrow && !aggregated);
  const toggleIndex = () => {
    setIndexCollapsed(!indexCollapsed);
    if (graph) return;
    try {
      localStorage.setItem('kb_index_collapsed', indexCollapsed ? '0' : '1');
    } catch { /* 无本地存储时仅在当前页面生效 */ }
  };

  const discovery = graph && !!context.lens;
  const filter = discovery && <div className="kb-discovery-bar">
    <DiscoveryFilter lens={context.lens} basis={context.basis} counts={page?.counts}
      basisCounts={page?.basisCounts} readingCount={page?.readingCount} />
    {page && <span aria-live="polite">{page.total} 条</span>}
    {page && card && <Link to={'/kb/graph?' + new URLSearchParams({
      planLine: card.key, ...(context.scopeId ? { scopeId: context.scopeId } : {}),
    })}>固定或归并当前线</Link>}
  </div>;
  if (!page) return (
    <>{filter}
    {error ? <div className="kb-story-message" role="alert">
      {context.angle ? '视角不可用或已失效，请检查工作区、范围和访问权限。' : '故事线加载失败。'}
      <button type="button" onClick={retry}>重试</button>
    </div> :
    <div className="kb-fill kb-story-browser" data-single={narrow}>
      {(!narrow || !selectedKey) && <ContentSkeleton variant="list" rows={8} label="正在加载故事线索引…" showBar={narrow} />}
      {(!narrow || selectedKey) && <ContentSkeleton variant="detail" label="正在加载故事线详情…" showBar />}
    </div>}
    </>
  );

  return (
    <>{filter}
    <div className="kb-fill kb-story-browser" data-collapsed={collapsed} data-single={narrow || !card || aggregated}>
      {showIndex && (
        <aside ref={indexRef} aria-label="故事线索引" className="kb-story-index">
          {collapsed ? (
            <button type="button" className="kb-story-collapse" onClick={toggleIndex} aria-label="展开故事线索引">
              <PanelLeftOpen size={17} aria-hidden="true" />目录
            </button>
          ) : (
            <>
              <div className="kb-story-index-head">
                <div className="kb-story-index-title">
                  <strong>{page.angle ? '相关故事线' : discovery ? '发现列表' : '故事线'}</strong>
                  {!discovery && <span aria-live="polite">{page.total} 条</span>}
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
                {page.outside?.key === selectedKey && !cards.some(c => c.key === selectedKey) && (
                  <small role="status">{page.outside.reading ? '当前故事线在后续页，已打开详情。' : '当前阅读的故事线不在此列表中。'}</small>
                )}
              </div>
              {selectedKey && !card && (
                page.first === selectedKey && page.choices?.length ? (
                  <p className="kb-story-message" role="status">
                    原故事线已拆分，请选择
                    {page.choices.map(c => <button type="button" key={c.key} onClick={() => selectLine(c.key)}>{c.label}</button>)}
                  </p>
                ) : (
                  <>
                    <p className="kb-story-message" role="status">当前范围内找不到所选故事线，请重新选择。</p>
                    <div style={{ padding: '0 12px' }}>
                      <WorkspaceAccessNotice
                        kind="storyline"
                        resourceId={selectedKey}
                        resourceLabel="故事线"
                        httpStatus={404}
                        backTo="/kb/storylines"
                        backLabel="故事线列表"
                        compact
                        onlySwitchPrompt
                      />
                    </div>
                  </>
                )
              )}
              {page.lens === 'reading' ? (
                <ReadingList key={page.snapshot} cards={cards} context={context} selected={selectedKey}
                  answers={reviews} setAnswers={setReviews} enabled={!!page.reviewEnabled} onSelect={selectLine} />
              ) : cards.length ? (
                <StorylineIndexTree
                  cards={cards}
                  selectedKey={selectedKey ?? ''}
                  onSelect={selectLine}
                  describe={page.lens === 'discovery' || page.lens === 'leads'
                    ? card => card.perspective && perspectiveSummary(card.perspective)
                    : undefined}
                />
              ) : (
                <p className="kb-story-message" role="status">
                  {query || context.source ? '没有匹配的故事线，试试其他关键词或清除筛选。' : page.lens === 'index' ? <>暂无索引。<Link to={graphHref('discover', context.scopeId)}>去图谱发现故事线</Link></> : page.lens === 'discovery' ? '当前范围暂无这类发现。' : page.lens === 'leads' ? '暂无待核线索。' : page.angle?'当前视角暂无匹配，后续会议有新依据时会自动更新。':'当前范围暂无故事线。'}
                </p>
              )}
              {page.next !== null && (
                <div className="kb-story-more">
                  {error && <span role="alert">更多故事线加载失败。</span>}
                  <button type="button" onClick={error ? retry : more} disabled={loading}
                    aria-label={error ? '重试加载更多故事线' : '加载更多故事线'}>
                    {loading ? '正在加载…' : error ? '重试' : '加载更多'} · {cards.length}/{page.total}
                  </button>
                </div>
              )}
            </>
          )}
        </aside>
      )}
      {card && (
        <div role="region" aria-label="故事线详情" className="kb-story-detail">
          {narrow && !aggregated && (
            <button ref={backRef} type="button" aria-label="返回故事线目录" className="kb-story-back" onClick={() => clear('line')}>
              <ArrowLeft size={16} aria-hidden="true" /> 返回目录
            </button>
          )}
          <StorylineReader review={card.reading && reviews.get(card.reading.revision)} key={card.key+(aggregated?page.snapshot:'')} card={card} context={context} onSelect={selectLine}
            angleNote={page.angle && <>
              {page.angle.kind==='bundle'?<p className="kb-story-goal">组合视角 · 按来源动态更新，重复证据只计一次</p>:<AngleEvidence angle={page.angle} card={card} scopeId={context.scopeId}/>}
              {page.workbench && !context.source && (graph
                ? <AngleActions ctx={context} view={page.workbench} angle={page.angle} refresh={retry} />
                : <Link className="kb-angle-edit" to={graphAngleHref(page.angle.id, context.scopeId, card.key)}>在图谱中调整视角</Link>)}
            </>} />
        </div>
      )}
    </div>
  </>
  );
}
