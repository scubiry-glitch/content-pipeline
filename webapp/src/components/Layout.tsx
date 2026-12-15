import { Suspense, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { ChevronDown, LayoutGrid, Palette, Search, Settings } from 'lucide-react';
import { PageLoading } from '../shared/WorkspaceScreen';
import { PortalCommandPalette } from '../pages/portal/PortalCommandPalette';
import { NotificationBell } from './NotificationBell';
import { ThemeSwitcher } from './ThemeSwitcher';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';
import { useTheme } from '../themes';
import { mainNavItems, systemNavItems, isActivePath } from '../config/navigation';
import { preloadMeetingPath } from '../apps/meeting/preload';
import { preloadKnowledgePath } from '../apps/knowledge/preload';
import { preloadCeoPath } from '../apps/ceo/preload';
import './Layout.css';

function preloadNavRoute(to: string) {
  if (to === '/meeting' || to.startsWith('/meeting/')) void preloadMeetingPath(to);
  else if (to === '/kb' || to.startsWith('/kb/') || to.startsWith('/knowledge')) void preloadKnowledgePath(to);
  else if (to === '/ceo' || to.startsWith('/ceo/')) void preloadCeoPath(to);
}

const frequent = mainNavItems.filter(({ to }) => ['/meeting/today', '/kb', '/tasks', '/expert-library'].includes(to));
type Panel = 'apps' | 'search' | 'theme';

export function Layout() {
  const [panel, setPanel] = useState<Panel | null>(null);
  const { currentTheme, setTheme } = useTheme();
  const { pathname } = useLocation();
  const menu = useRef<HTMLDivElement>(null);
  const toggle = (next: Panel) => setPanel(prev => prev === next ? null : next);
  const close = () => setPanel(null);
  const current = mainNavItems.find(item => isActivePath(pathname, item));

  useEffect(() => {
    setPanel(null);
  }, [pathname]);

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.isComposing) return;
      if (event.key === 'Escape' && panel === 'apps') {
        close();
        menu.current?.querySelector('button')?.focus();
      }
      if (!event.metaKey && !event.ctrlKey) return;
      if (event.key.toLowerCase() === 'k') {
        event.preventDefault();
        toggle('search');
      } else if (event.shiftKey && event.key.toLowerCase() === 't') {
        event.preventDefault();
        toggle('theme');
      }
    }
    function dismiss(event: Event) {
      if (panel === 'apps' && !menu.current?.contains(event.target as Node)) close();
    }
    window.addEventListener('keydown', keydown);
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      window.removeEventListener('keydown', keydown);
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [panel]);

  return (
    <div className="app-container">
      <PortalCommandPalette open={panel === 'search'} onClose={close} />
      <ThemeSwitcher isOpen={panel === 'theme'} onClose={close} currentTheme={currentTheme} onThemeChange={setTheme} />
      <header className="mf-bar">
        <div className="mf-bar-inner">
          <Link className="mf-brand" to="/" aria-label="墨凡笔记 · 返回中枢"><span>墨</span><b>墨凡笔记</b></Link>
          <div className="mf-apps" ref={menu}>
            <button type="button" aria-label="切换应用" title="切换应用" aria-expanded={panel === 'apps'}
              className="mf-tool" onClick={() => toggle('apps')}>
              <LayoutGrid size={17} /><span>{current?.label ?? '应用'}</span><ChevronDown size={13} />
            </button>
            {panel === 'apps' && (
              <nav aria-label="全部应用" className="mf-app-menu">
                {mainNavItems.map(item => (
                  <Link key={item.to} to={item.to} aria-current={item === current ? 'page' : undefined}
                    onMouseEnter={() => preloadNavRoute(item.to)}
                    onFocus={() => preloadNavRoute(item.to)}
                    onClick={close}>
                    {item.label}
                  </Link>
                ))}
                <div>{systemNavItems.map(item => <Link key={item.to} to={item.to} onClick={close}>{item.label}</Link>)}</div>
              </nav>
            )}
          </div>
          <nav aria-label="常用应用" className="mf-frequent">
            {frequent.map(item => (
              <Link key={item.to} to={item.to}
                onMouseEnter={() => preloadNavRoute(item.to)}
                onFocus={() => preloadNavRoute(item.to)}
                aria-current={item === current ? 'page' : undefined}>{item.label}</Link>
            ))}
          </nav>
          <div className="mf-actions">
            <WorkspaceSwitcher />
            <button type="button" className="mf-tool mf-search" aria-label="搜索页面" title="快捷导航" onClick={() => toggle('search')}>
              <Search size={17} /><span>搜索页面</span><kbd>⌘ K</kbd>
            </button>
            <button type="button" className="mf-tool" aria-label="切换主题" title="切换主题" onClick={() => toggle('theme')}><Palette size={18} /></button>
            <NotificationBell />
            <Link className="mf-tool" to="/settings" aria-label="设置" title="设置"><Settings size={18} /></Link>
          </div>
        </div>
      </header>
      {current?.children && current.children.length > 1 && (
        <nav className="mf-tabs" aria-label="模块内导航">
          <div>
            {current.children.map(child => (
              <NavLink key={child.to} to={child.to} end={child.to === current.to}>{child.label}</NavLink>
            ))}
          </div>
        </nav>
      )}
      <main className={pathname.startsWith('/tasks/') ? 'app-main app-main-fullwidth' : 'app-main'}>
        <Suspense fallback={<PageLoading />}><Outlet /></Suspense>
      </main>
    </div>
  );
}
