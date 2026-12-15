import { PageLoading } from '../../shared/WorkspaceScreen';
import { Suspense, useEffect, useRef } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { Link, Outlet, useLocation, useSearchParams } from 'react-router-dom';
import './_tokens.css';
import { PersonDrawerProvider } from './shared/PersonDrawerProvider';
import { PersonDrawer } from './shared/PersonDrawer';
import { BookOpen, CalendarDays, Compass, Globe2, LayoutGrid, ListChecks, Moon, PanelsTopLeft } from 'lucide-react';
import { WorkspacePill } from '../../components/WorkspacePill';
import { CeoDirtyBar } from './shared/CeoDirtyBar';
import { preloadCeoPath } from './preload';

type Mode = 'external' | 'internal';
type ExtTab = 'meetings' | 'library';
type IntTab = 'ceo' | 'planning' | 'brain';

function useModeFromPath(): { mode: Mode; extTab: ExtTab; intTab: IntTab } {
  const { pathname } = useLocation();
  const isInternal = pathname.startsWith('/ceo/internal');
  const mode: Mode = isInternal ? 'internal' : 'external';
  const extTab: ExtTab = pathname.includes('/external/library') ? 'library' : 'meetings';
  const intTab: IntTab = pathname.includes('/internal/brain')
    ? 'brain'
    : pathname.includes('/internal/ceo/planning')
      ? 'planning'
      : 'ceo';
  return { mode, extTab, intTab };
}

const MODE_DEFAULTS = {
  external: '/ceo/external/meetings',
  internal: '/ceo/internal/ceo',
} as const;

const TABS = {
  external: [
    { id: 'meetings', label: '会议', icon: CalendarDays, path: MODE_DEFAULTS.external },
    { id: 'library', label: '执行账本', icon: LayoutGrid, path: '/ceo/external/library' },
  ],
  internal: [
    { id: 'ceo', label: 'CEO 主页', icon: PanelsTopLeft, path: MODE_DEFAULTS.internal },
    { id: 'planning', label: '规划台', icon: ListChecks, path: '/ceo/internal/ceo/planning' },
    { id: 'brain', label: '外脑图书馆', icon: BookOpen, path: '/ceo/internal/brain' },
  ],
} as const;

const WORLDS = [
  { id: 'external', label: '外部', icon: Globe2 },
  { id: 'internal', label: '内部', icon: Moon },
] as const;

export function WorldShell() {
  const { currentWorkspace } = useAuth();
  const workspaceId = currentWorkspace?.id;
  const previous = useRef(workspaceId);
  const [, setSearchParams] = useSearchParams();
  useEffect(() => {
    const changed = previous.current && previous.current !== workspaceId;
    previous.current = workspaceId;
    if (changed) setSearchParams(params => {
      const next = new URLSearchParams(params);
      for (const key of ['scopeId', 'scopes', 'axes']) next.delete(key);
      return next;
    }, { replace: true });
  }, [workspaceId, setSearchParams]);
  const { mode, extTab, intTab } = useModeFromPath();
  const { pathname, search, hash } = useLocation();
  const internal = mode === 'internal';
  const tab = internal ? intTab : extTab;

  return (
    <PersonDrawerProvider key={workspaceId}>
      <PersonDrawer />
      <div className={internal ? 'ceo-proto ceo-world ceo-proto-internal' : 'ceo-proto ceo-world'}>
        <header className="ceo-bar">
          <Link to="/" className="ceo-brand" aria-label="返回中枢大堂" title="返回中枢大堂">
            <Compass size={22} strokeWidth={1.7} aria-hidden="true" />
            <span>决策驾驶舱</span>
          </Link>
          <nav className="ceo-tabs" aria-label="驾驶舱导航">
            {TABS[mode].map(({ id, label, icon: Icon, path }) => (
              <Link key={id} to={path}
                onMouseEnter={() => { void preloadCeoPath(path); }}
                onFocus={() => { void preloadCeoPath(path); }}
                aria-current={id === tab ? 'page' : undefined}>
                <Icon size={16} aria-hidden="true" />{label}
              </Link>
            ))}
          </nav>
          <nav className="ceo-worlds" aria-label="世界切换">
            {WORLDS.map(({ id, label, icon: Icon }) => {
              const dest = id === mode ? { pathname, search, hash } : MODE_DEFAULTS[id];
              const destPath = typeof dest === 'string' ? dest : dest.pathname;
              return (
              <Link key={id} aria-label={label + '世界'} aria-current={id === mode ? 'true' : undefined}
                onMouseEnter={() => { void preloadCeoPath(destPath); }}
                onFocus={() => { void preloadCeoPath(destPath); }}
                to={dest}>
                <Icon size={15} aria-hidden="true" />
                <span>{label}<span>世界</span></span>
              </Link>
              );
            })}
          </nav>
          <div className="ceo-current-workspace">
            <WorkspacePill tone={internal ? 'dark' : 'light'} size="xs" />
          </div>
        </header>
        <div className="ceo-world-content">
          {internal && <CeoDirtyBar />}
          <Suspense fallback={<PageLoading />}><Outlet /></Suspense>
        </div>
      </div>
    </PersonDrawerProvider>
  );
}

export default WorldShell;
