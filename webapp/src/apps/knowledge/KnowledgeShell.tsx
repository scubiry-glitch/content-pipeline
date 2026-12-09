// webapp/src/apps/knowledge/KnowledgeShell.tsx
// 知识库独立看板主壳（/kb/*）：脱离旧版杂乱侧边栏，宣纸暖白 / 深海夜墨双主题切换；
// 窄屏（≤860px）左侧导航收进抽屉，顶栏汉堡按钮打开，切换路由或按 Esc 自动收起
import { createContext, useContext, useEffect, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { WorkspacePill } from '../../components/WorkspacePill';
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

interface NavItem {
  to: string;
  label: string;
  icon: string;
  exact?: boolean;
}

const NAV_GROUPS: ReadonlyArray<{ label: string; items: readonly NavItem[] }> = [
  {
    label: '分析与脉络',
    items: [
      { to: '/kb', label: '总览看板', icon: '◈', exact: true },
      { to: '/kb/graph', label: '知识图谱树', icon: '⬡' },
      { to: '/kb/storylines', label: '故事线', icon: '≋' },
      { to: '/kb/pivot', label: '透视矩阵', icon: '⊞' },
      { to: '/kb/timeline', label: '时间轴', icon: '⟿' },
    ],
  },
  {
    label: '资产与概念',
    items: [
      { to: '/kb/documents', label: '文档节点', icon: '◫' },
      { to: '/kb/routes', label: '概念与路由', icon: '⌘' },
      { to: '/kb/story-topic-routes', label: '概念主题路由', icon: '⌗' },
      { to: '/kb/matrix', label: '能力 × 项目', icon: '▦' },
    ],
  },
  {
    label: '管道与质检',
    items: [
      { to: '/kb/ingest', label: '入库进度', icon: '⇣' },
      { to: '/kb/ingest-board', label: '入库看板', icon: '▤' },
      { to: '/kb/runs', label: '运行状况', icon: '◉' },
      { to: '/kb/scheduler-runs', label: '调度历史', icon: '⟳' },
      { to: '/kb/qc', label: '流水线体检卡', icon: '✦' },
      { to: '/kb/research-products', label: '研究产品', icon: '◈' },
    ],
  },
];

const ALL_NAV = NAV_GROUPS.flatMap((g) => g.items);

export function KnowledgeShell() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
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

  const activeItem =
    ALL_NAV.find((item) =>
      item.exact
        ? pathname === item.to || pathname === `${item.to}/`
        : pathname === item.to || pathname.startsWith(`${item.to}/`),
    ) ?? ALL_NAV[0];

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = search.trim();
    if (!q) return;
    navigate(`/kb/storylines?q=${encodeURIComponent(q)}`);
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
          aria-label="知识看板导航"
          data-collapsed={collapsed ? 'true' : 'false'}
          style={
            collapsed
              ? {
                  width: 52,
                  padding: '18px 6px 16px',
                  alignItems: 'center',
                  overflow: 'hidden',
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
                <div className="kb-brand-title">知识看板</div>
                <div className="kb-brand-sub">Knowledge Studio</div>
              </div>
            )}
          </Link>

          {NAV_GROUPS.map((group) => (
            <div key={group.label} className="kb-nav-group" style={collapsed ? { width: '100%' } : undefined}>
              {!collapsed && <div className="kb-nav-group-label">{group.label}</div>}
              {group.items.map((item) => {
                const isActive =
                  item.exact
                    ? pathname === item.to || pathname === `${item.to}/`
                    : pathname === item.to || pathname.startsWith(`${item.to}/`);
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    className={`kb-nav-link ${isActive ? 'active' : ''}`}
                    title={item.label}
                    style={
                      collapsed
                        ? { justifyContent: 'center', padding: '8px 0', fontSize: 15 }
                        : undefined
                    }
                  >
                    <span className="kb-nav-icon">{item.icon}</span>
                    {!collapsed && <span>{item.label}</span>}
                  </Link>
                );
              })}
            </div>
          ))}

          <div className="kb-rail-footer" style={collapsed ? { width: '100%' } : undefined}>
            <Link to="/ceo/internal/ceo/planning" className="kb-rail-ext" title="CEO 规划台" style={collapsed ? { justifyContent: 'center' } : undefined}>
              {!collapsed && <span>CEO 规划台</span>}
              <span>↗</span>
            </Link>
            <Link to="/meeting" className="kb-rail-ext" title="会议工作台" style={collapsed ? { justifyContent: 'center' } : undefined}>
              {!collapsed && <span>会议工作台</span>}
              <span>↗</span>
            </Link>
            <Link to="/" className="kb-rail-ext" title="中枢大堂" style={collapsed ? { justifyContent: 'center' } : undefined}>
              {!collapsed && <span>中枢大堂</span>}
              <span>↗</span>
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
                ☰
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
                  {collapsed ? '»' : '«'}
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
                <span style={{ fontSize: 12, color: 'var(--kb-ink-4)' }}>⌕</span>
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索故事线、议题…"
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
                <span aria-hidden>{theme === 'light' ? '☾' : '☀'}</span>
                <span className="kb-theme-label">{theme === 'light' ? '夜墨' : '宣纸'}</span>
              </button>
            </div>
          </header>

          <main className="kb-content">
            <Outlet />
          </main>
        </div>
      </div>
    </KnowledgeShellContext.Provider>
  );
}
