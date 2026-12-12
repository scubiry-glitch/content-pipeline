// webapp/src/apps/knowledge/KnowledgeShell.tsx
// 知识库独立看板主壳（/kb/*）：脱离旧版杂乱侧边栏，宣纸暖白 / 深海夜墨双主题切换；
// 窄屏（≤860px）左侧导航收进抽屉，顶栏汉堡按钮打开，切换路由或按 Esc 自动收起
import { createContext, useContext, useEffect, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ArrowUpRight, ChevronsLeft, ChevronsRight, Menu, Moon, Search, Sun, X } from 'lucide-react';
import { WorkspacePill } from '../../components/WorkspacePill';
import { KnowledgeNavigation, KnowledgeSections } from './KnowledgeNavigation';
import { knowledgeSection } from './navigation';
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
  useEffect(() => setSearch(keyword), [keyword, pathname]);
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
  }, [pathname]);

  useEffect(() => {
    if (!railOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRailOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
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
    if (!q && !keyword) return;
    const current = new URLSearchParams(query);
    const next = new URLSearchParams();
    const scope = current.get('scopeId');
    const source = current.get('source');
    if (scope) next.set('scopeId', scope);
    if (onStories && source) next.set('source', source);
    if (q) next.set('q', q);
    setSearch(q);
    navigate(next.size ? `/kb/storylines?${next}` : '/kb/storylines');
  };

  return (
    <KnowledgeShellContext.Provider value={{ insideShell: true, basePath: '/kb' }}>
      <div className="kb-studio" data-kb-theme={theme} data-rail-open={railOpen ? 'true' : 'false'}>
        {railOpen && (
          <button type="button" className="kb-scrim" aria-label="关闭导航" onClick={() => setRailOpen(false)} />
        )}
        <aside
          className="kb-rail"
          id="kb-rail"
          aria-hidden={isNarrow && !railOpen || undefined}
          aria-label="知识看板导航"
          data-collapsed={collapsed ? 'true' : 'false'}
          style={
            collapsed
              ? {
                  width: 52,
                  padding: '18px 6px 16px',
                  alignItems: 'center',
                  overflowX: 'hidden',
                }
              : undefined
          }
        >
          <Link
            to="/kb"
            className="kb-brand"
            title="知识看板"
            style={collapsed ? { justifyContent: 'center' } : undefined}
          >
            <span className="kb-brand-mark">知</span>
            {!collapsed && (
              <div>
                <div className="kb-brand-title">知识库</div>
                <div className="kb-brand-sub">知识与研究</div>
              </div>
            )}
          </Link>

          <KnowledgeNavigation collapsed={collapsed} close={() => setRailOpen(false)} />

          <div className="kb-rail-footer" style={collapsed ? { width: '100%' } : undefined}>
            <Link to="/ceo/internal/ceo/planning" className="kb-rail-ext" title="CEO 规划台" style={collapsed ? { justifyContent: 'center' } : undefined}>
              {!collapsed && <span>CEO 规划台</span>}
              <ArrowUpRight size={15}/>
            </Link>
            <Link to="/meeting" className="kb-rail-ext" title="会议工作台" style={collapsed ? { justifyContent: 'center' } : undefined}>
              {!collapsed && <span>会议工作台</span>}
              <ArrowUpRight size={15}/>
            </Link>
            <Link to="/" className="kb-rail-ext" title="中枢大堂" style={collapsed ? { justifyContent: 'center' } : undefined}>
              {!collapsed && <span>中枢大堂</span>}
              <ArrowUpRight size={15}/>
            </Link>
          </div>
        </aside>

        <div className="kb-main">
          <header className="kb-topbar">
            <div className="kb-topbar-left">
              <button
                type="button"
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
              <form className="kb-search-box" onSubmit={handleSearch}>
                <button type="submit" className="kb-story-search-submit" aria-label="搜索故事线">
                  <Search size={16} aria-hidden="true" />
                </button>
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  maxLength={200}
                  placeholder="搜索故事线、议题或主体"
                  aria-label="全局搜索知识故事线"
                />
              </form>
              <WorkspacePill />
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
            <Outlet />
          </main>
        </div>
      </div>
    </KnowledgeShellContext.Provider>
  );
}
