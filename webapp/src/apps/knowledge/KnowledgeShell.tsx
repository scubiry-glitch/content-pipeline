// webapp/src/apps/knowledge/KnowledgeShell.tsx
// 知识库独立看板主壳（/kb/*）：脱离旧版杂乱侧边栏，宣纸暖白 / 深海夜墨双主题切换；
// 窄屏（≤860px）左侧导航收进抽屉，顶栏汉堡按钮打开，切换路由或按 Esc 自动收起
import { createContext, Suspense, useContext, useEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { CalendarDays, ChevronsLeft, ChevronsRight, Compass, House, Menu, Moon, Search, Sun, X } from 'lucide-react';
import { WorkspacePill } from '../../components/WorkspacePill';
import { PageLoading } from '../../shared/WorkspaceScreen';
import { KnowledgeNavigation, KnowledgeSections } from './KnowledgeNavigation';
import { knowledgeSection } from './navigation';
import { preloadKnowledgePath } from './preload';
import { preloadMeetingPath } from '../meeting/preload';
import { preloadCeoPath } from '../ceo/preload';
import { KnowledgeEvidenceAskProvider } from './KnowledgeEvidenceAsk';
import './knowledge-studio.css';

interface KnowledgeShellContextValue {
  insideShell: boolean;
  basePath: '/kb' | '/knowledge';
}

const KnowledgeShellContext = createContext<KnowledgeShellContextValue>({
  insideShell: false,
  basePath: '/knowledge',
});

export function useKnowledgeShell() {
  return useContext(KnowledgeShellContext);
}

export function KnowledgeShell() {
  const { pathname, search: query } = useLocation();
  const navigate = useNavigate();
  const onStories = pathname === '/kb/storylines' || pathname === '/kb/storylines/';
  const keyword = onStories ? new URLSearchParams(query).get('q') ?? '' : '';
  const [search, setSearch] = useState(keyword);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const rail = useRef<HTMLElement>(null);
  const main = useRef<HTMLDivElement>(null);
  function dismissSearch() {
    setSearch(keyword);
    setSearchOpen(false);
    searchTrigger.current?.focus();
  }

  useEffect(() => {
    setSearch(keyword);
    setSearchOpen(false);
  }, [keyword, pathname]);
  useEffect(() => {
    if (searchOpen) searchInput.current?.focus();
  }, [searchOpen]);
  const [railOpen, setRailOpen] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(() => {
    try {
      return localStorage.getItem('kb_rail_collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 860px)').matches : false,
  );

  // 窄屏走抽屉（CSS 断点 860px），折叠样式只作用于桌面
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 860px)');
    const onChange = (e: MediaQueryListEvent) => setIsNarrow(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const toggleRailCollapsed = () => {
    setRailCollapsed((v) => {
      try {
        localStorage.setItem('kb_rail_collapsed', v ? '0' : '1');
      } catch {
        /* ignore */
      }
      return !v;
    });
  };
  const collapsed = railCollapsed && !isNarrow && !railOpen;

  // 切换页面后自动收起抽屉
  useEffect(() => {
    setRailOpen(false);
    setSearchOpen(false);
  }, [pathname, isNarrow]);

  useEffect(() => {
    if (!railOpen) return;
    const content = main.current;
    if (content) content.inert = true;
    (rail.current?.querySelector<HTMLElement>('[aria-current="page"]') ?? rail.current?.querySelector<HTMLElement>('.kb-brand'))?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setRailOpen(false);
        if (content) content.inert = false;
        menuTrigger.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      if (content) content.inert = false;
      window.removeEventListener('keydown', onKey);
    };
  }, [railOpen]);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('kb_studio_theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  const toggleTheme = () => {
    const next = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    try {
      localStorage.setItem('kb_studio_theme', next);
    } catch {
      /* ignore */
    }
  };

  const activeItem = knowledgeSection(pathname) ?? { label: '总览' };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = search.trim();
    if (!q && !keyword) {
      searchInput.current?.focus();
      return;
    }
    setSearchOpen(false);
    const current = new URLSearchParams(query);
    const next = new URLSearchParams();
    const scope = current.get('scopeId');
    const source = current.get('source');
    if (scope) next.set('scopeId', scope);
    if(onStories&&current.has('angle'))next.set('angle',current.get('angle')!);
    if (onStories && source) next.set('source', source);
    if (q) next.set('q', q);
    setSearch(q);
    navigate(next.size ? `/kb/storylines?${next}` : '/kb/storylines');
  };

  return (
    <KnowledgeShellContext.Provider value={{ insideShell: true, basePath: '/kb' }}>
      <KnowledgeEvidenceAskProvider>
      <div className="kb-studio" data-kb-theme={theme} data-rail-open={railOpen ? 'true' : 'false'}>
        {railOpen && (
          <button type="button" className="kb-scrim" aria-label="关闭导航" onClick={() => setRailOpen(false)} />
        )}
        <aside
          ref={rail}
          className="kb-rail"
          id="kb-rail"
          aria-hidden={isNarrow && !railOpen || undefined}
          aria-label="知识看板导航"
          data-collapsed={collapsed ? 'true' : 'false'}
        >
          <Link to="/kb" className="kb-brand" title="知识库总览" aria-label="知识库总览"
            onMouseEnter={() => { void preloadKnowledgePath('/kb'); }}
            onFocus={() => { void preloadKnowledgePath('/kb'); }}
            onClick={() => setRailOpen(false)}>
            <span className="kb-brand-mark">知</span>
            {!collapsed && <span className="kb-brand-title">知识库</span>}
          </Link>
          <KnowledgeNavigation collapsed={collapsed} close={() => setRailOpen(false)} />

          <div className="kb-rail-footer">
            <Link to="/ceo/internal/ceo/planning" className="kb-rail-ext" title="CEO 规划台" aria-label="CEO 规划台"
              onMouseEnter={() => { void preloadCeoPath('/ceo/internal/ceo/planning'); }}
              onFocus={() => { void preloadCeoPath('/ceo/internal/ceo/planning'); }}>
              <Compass size={17} />{!collapsed && 'CEO 规划台'}
            </Link>
            <Link to="/meeting" className="kb-rail-ext" title="会议工作台" aria-label="会议工作台"
              onMouseEnter={() => { void preloadMeetingPath('/meeting'); }}
              onFocus={() => { void preloadMeetingPath('/meeting'); }}>
              <CalendarDays size={17} />{!collapsed && '会议工作台'}
            </Link>
            <Link to="/" className="kb-rail-ext" title="中枢大堂" aria-label="中枢大堂"
              onMouseEnter={() => { void import('../../pages/portal/integrated/IntegratedHome').catch(() => {}); }}
              onFocus={() => { void import('../../pages/portal/integrated/IntegratedHome').catch(() => {}); }}>
              <House size={17} />{!collapsed && '中枢大堂'}
            </Link>
          </div>
        </aside>

        <div className="kb-main" ref={main}>
          <header className="kb-topbar" data-search-open={searchOpen}>
            <div className="kb-topbar-left">
              <button
                type="button"
                ref={menuTrigger}
                className="kb-menu-btn"
                aria-label={railOpen ? '收起导航' : '打开导航'}
                aria-expanded={railOpen}
                aria-controls="kb-rail"
                onClick={() => setRailOpen((v) => !v)}
              >
                {railOpen ? <X size={18} /> : <Menu size={18} />}
              </button>
              {!isNarrow && (
                <button
                  type="button"
                  className="kb-menu-btn kb-rail-toggle"
                  aria-label={collapsed ? '展开主导航' : '收窄主导航'}
                  aria-pressed={collapsed}
                  title={collapsed ? '展开主导航' : '收窄为图标栏'}
                  onClick={toggleRailCollapsed}
                >
                  {collapsed ? <ChevronsRight size={16}/> : <ChevronsLeft size={16}/>}
                </button>
              )}
              <span className="kb-crumb-root" style={{ fontSize: 12.5, color: 'var(--kb-ink-3)' }}>
                知识库
              </span>
              <span className="kb-crumb-sep">/</span>
              <span className="kb-crumb-active">
                {pathname.startsWith('/kb/nodes/') ? '节点详情' : activeItem.label}
              </span>
            </div>

            <div className="kb-topbar-right">
              {isNarrow && (
                <button type="button" className="kb-menu-btn kb-open-search" ref={searchTrigger}
                  aria-expanded={searchOpen} aria-controls="kb-search" aria-label="打开知识库搜索"
                  onClick={() => setSearchOpen(true)}><Search size={18} /></button>
              )}
              <form id="kb-search" className="kb-search-box" role="search" onSubmit={handleSearch}
                onKeyDown={e => {
                  if (searchOpen && e.key === 'Escape' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    dismissSearch();
                  }
                }}>
                <button type="submit" className="kb-story-search-submit" aria-label="搜索故事线">
                  <Search size={16} aria-hidden="true" />
                </button>
                <input
                  ref={searchInput}
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  maxLength={200}
                  placeholder="搜索故事线、议题或主体"
                  aria-label="全局搜索知识故事线"
                />
                {searchOpen && <button type="button" className="kb-menu-btn" aria-label="取消搜索" onClick={dismissSearch}><X size={18} /></button>}
              </form>
              <WorkspacePill tone={theme} />
              <button
                type="button"
                className="kb-theme-btn"
                onClick={toggleTheme}
                title="切换宣纸暖白 / 深海夜墨主题"
                aria-label={theme === 'light' ? '切换到深海夜墨主题' : '切换到宣纸暖白主题'}
              >
                <span aria-hidden>{theme === 'light' ? <Moon size={16}/> : <Sun size={16}/>}</span>
                <span className="kb-theme-label">{theme === 'light' ? '夜墨' : '宣纸'}</span>
              </button>
            </div>
          </header>

          <KnowledgeSections />
          <main className="kb-content">
            <Suspense fallback={<PageLoading />}>
              <Outlet />
            </Suspense>
          </main>
        </div>
      </div>
      </KnowledgeEvidenceAskProvider>
    </KnowledgeShellContext.Provider>
  );
}
